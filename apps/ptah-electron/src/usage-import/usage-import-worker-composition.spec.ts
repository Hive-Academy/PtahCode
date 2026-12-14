/**
 * The usage import worker's composition.
 *
 * - Load order: the composition graph holds `@injectable`
 *   classes, so tsyringe refuses to load before `reflect-metadata`. The
 *   negative case runs first, while this file's realm has no polyfill
 *   (`jest.setup.ts` does not import it).
 * - The graph loads without `electron`: the worker runs in a utility
 *   process, where the main-process `electron` module is not available.
 * - Compose on a real temp DB that the "main process" already migrated with
 *   SESSION_STORE_MIGRATIONS: the worker connection runs with
 *   `wal_autocheckpoint = 0`, the instrumented cursor store is the one the
 *   service writes through, and `close` closes the connection.
 * - Dedupe against live rows: a Claude turn already recorded live by `sdk-owner`, and a Codex
 *   rollout whose thread has a `codex-checkpoint` row, add 0 billable rows.
 *
 * The installed better-sqlite3 targets the Electron ABI, so the connection is
 * node:sqlite behind the `SqliteDatabase` shape, as the session-store specs do.
 */
// The import collectors (Grok, Kimi, OpenCode, Antigravity) find their roots
// under the user's home. Jest's sandboxed `process.env` never reaches libuv's
// `os.homedir()`, so the home is redirected here, keeping every pass on the
// fixtures below and never on the developer's real transcripts.
const mockHome = { dir: '' };
jest.mock('node:os', () => {
  const actual = jest.requireActual<typeof import('node:os')>('node:os');
  return {
    ...actual,
    homedir: () => {
      // Never fall back to the real home: a pass there would read the
      // developer's own transcripts.
      if (!mockHome.dir) throw new Error('mockHome.dir is not set');
      return mockHome.dir;
    },
  };
});
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  SessionUsageContribution,
  SqliteDatabase,
  UsageImportStatusPatch,
} from '@ptah-extension/persistence-sqlite';
import type {
  ReconciliationCursorStore,
  UsageImportComposition,
  UsageImportRootsSnapshot,
  UsageImportWorkerLogger,
  UsageReconciliationPassOutcome,
} from '@ptah-extension/usage-analytics';

import type * as CompositionModuleNs from './usage-import-worker-composition';
import type * as PersistenceModuleNs from '@ptah-extension/persistence-sqlite';

type CompositionModule = typeof CompositionModuleNs;
type PersistenceModule = typeof PersistenceModuleNs;

const COMPOSITION = './usage-import-worker-composition';
const CLAUDE_SESSION = '7e5a1c2b-3d4f-4a6b-8c9d-0e1f2a3b4c5d';
const CODEX_THREAD = '0199a1b2-c3d4-4e5f-8a6b-7c8d9e0f1a2b';
const TURN_AT = '2026-01-01T00:00:00.000Z';
const TURN_MS = Date.parse(TURN_AT);
const COVERAGE_HALF_MS = 60_000;

const sandbox = mkdtempSync(join(tmpdir(), 'usage-import-composition-'));
// Grok and OpenCode read these first (from the sandboxed env, which they see).
const HOME_VARS = ['GROK_HOME', 'XDG_DATA_HOME'] as const;
const savedEnv = new Map(HOME_VARS.map((name) => [name, process.env[name]]));
mockHome.dir = join(sandbox, 'home');
mkdirSync(mockHome.dir, { recursive: true });
for (const name of HOME_VARS) process.env[name] = join(mockHome.dir, name.toLowerCase());

afterAll(() => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function sqlValue(value: unknown): SQLInputValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  throw new Error(`Unexpected SQL parameter: ${typeof value}`);
}

/** node:sqlite behind the `SqliteDatabase` shape the session store uses. */
function openNodeSqlite(file: string): SqliteDatabase {
  const raw = new DatabaseSync(file);
  return {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const statement = raw.prepare(sql);
      return {
        run: (...values: unknown[]) => {
          const result = statement.run(...values.map(sqlValue));
          return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
        },
        get: (...values: unknown[]) => statement.get(...values.map(sqlValue)),
        all: (...values: unknown[]) => statement.all(...values.map(sqlValue)),
        iterate: function* (...values: unknown[]): IterableIterator<unknown> {
          yield* statement.iterate(...values.map(sqlValue));
        },
      };
    },
    pragma: (source, options) => {
      const rows = raw.prepare(`PRAGMA ${source}`).all();
      if (!options?.simple) return rows;
      const first = rows[0];
      return first === undefined ? undefined : Object.values(first)[0];
    },
    close: () => raw.close(),
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: () => {
      throw new Error('transaction() is not used by the session store');
    },
  };
}

function createLogger(): UsageImportWorkerLogger & { readonly messages: string[] } {
  const messages: string[] = [];
  const record = (message: string | Error) => {
    messages.push(message instanceof Error ? message.message : message);
  };
  return { messages, debug: record, info: record, warn: record, error: record };
}

function loadPersistence(): PersistenceModule {
  return jest.requireActual<PersistenceModule>('@ptah-extension/persistence-sqlite');
}

function loadComposition(): CompositionModule {
  return jest.requireActual<CompositionModule>(COMPOSITION);
}

/** What main does before forking: open and migrate (SESSION_STORE_MIGRATIONS). */
async function migrateAsMain(dbPath: string, live: readonly SessionUsageContribution[] = []) {
  const { SessionStoreDatabase, SessionStatsRepository } = loadPersistence();
  const main = new SessionStoreDatabase(dbPath, createLogger(), openNodeSqlite);
  await main.ready();
  if (live.length > 0) await new SessionStatsRepository(main).recordEvent(live);
  main.close();
}

interface ComposedWorker {
  readonly composition: UsageImportComposition;
  readonly logger: ReturnType<typeof createLogger>;
  readonly commits: { count: number };
  readonly instrumented: jest.Mock;
  /** Every import status patch the service saved, in order. */
  readonly statuses: { sourceId: string; patch: UsageImportStatusPatch }[];
}

const COMPLETE = { claude: 'complete', codex: 'complete' } as const;

/** A legacy Codex root record, as the worker runtime normalizes a plain string root. */
function legacyCodexRoot(root: string) {
  return { root, accountRef: 'ambient', routeFingerprint: '' };
}

function snapshot(roots: Partial<UsageImportRootsSnapshot>): UsageImportRootsSnapshot {
  return { claudeRoots: [], codexRoots: [], coverage: COMPLETE, epoch: 1, ...roots };
}

async function composeWorker(dbPath: string, roots: UsageImportRootsSnapshot): Promise<ComposedWorker> {
  const { createUsageImportCompose } = loadComposition();
  const logger = createLogger();
  const commits = { count: 0 };
  const statuses: ComposedWorker['statuses'] = [];
  const instrumented = jest.fn((store: ReconciliationCursorStore): ReconciliationCursorStore => ({
    load: (sourceId, sourcePath) => store.load(sourceId, sourcePath),
    commit: (cursor, events) => {
      commits.count += 1;
      return store.commit(cursor, events);
    },
    loadDiscoveryKey: () => store.loadDiscoveryKey?.() ?? Promise.resolve(null),
    saveDiscoveryKey: (key) => store.saveDiscoveryKey?.(key) ?? Promise.resolve(),
    loadImportStatus: (sourceId) => store.loadImportStatus?.(sourceId) ?? Promise.resolve(null),
    saveImportStatus: (sourceId, patch) => {
      statuses.push({ sourceId, patch });
      return store.saveImportStatus?.(sourceId, patch) ?? Promise.resolve();
    },
  }));
  const composition = await createUsageImportCompose({ openDatabase: openNodeSqlite })(
    dbPath,
    { current: () => roots },
    logger,
    { instrumentCursorStore: instrumented },
  );
  return { composition, logger, commits, instrumented, statuses };
}

/** Start the service, wait for its first pass, then stop it. */
async function runFirstPass(composition: UsageImportComposition): Promise<UsageReconciliationPassOutcome> {
  const outcome = new Promise<UsageReconciliationPassOutcome>((resolve) => {
    composition.service.setPassObserver(resolve);
  });
  composition.service.start();
  try {
    return await outcome;
  } finally {
    composition.service.stop();
  }
}

interface ProviderRowCounts {
  readonly liveBillable: number;
  readonly replay: number;
  readonly replayBillable: number;
}

function countRows(dbPath: string, providerId: string): ProviderRowCounts {
  const raw = new DatabaseSync(dbPath);
  try {
    const row = raw
      .prepare(`SELECT
          COALESCE(SUM(source = 'live' AND billable = 1), 0) AS liveBillable,
          COALESCE(SUM(source = 'replay'), 0) AS replay,
          COALESCE(SUM(source = 'replay' AND billable = 1), 0) AS replayBillable
        FROM session_usage_turns WHERE provider_id = ?`)
      .get(providerId);
    return {
      liveBillable: Number(row?.['liveBillable']),
      replay: Number(row?.['replay']),
      replayBillable: Number(row?.['replayBillable']),
    };
  } finally {
    raw.close();
  }
}

/** Every ledger row; the redirected home keeps the import collectors from adding any. */
function totalRows(dbPath: string): number {
  const raw = new DatabaseSync(dbPath);
  try {
    return Number(raw.prepare('SELECT COUNT(*) AS n FROM session_usage_turns').get()?.['n']);
  } finally {
    raw.close();
  }
}

function liveContribution(
  overrides: Pick<SessionUsageContribution, 'sessionId' | 'producer' | 'runId' | 'providerId' | 'modelId' | 'eventKey'> &
    Partial<SessionUsageContribution>,
): SessionUsageContribution {
  return {
    turnId: 'turn-1',
    occurredAtMs: TURN_MS,
    inputTokens: 4,
    outputTokens: 321,
    cacheReadTokens: 45_678,
    cacheWriteTokens: 1_234,
    knownCostMicroUsd: null,
    costAuthority: 'unpriced',
    source: 'live',
    nativeThreadId: null,
    billable: true,
    coverageStartMs: TURN_MS - COVERAGE_HALF_MS,
    coverageEndMs: TURN_MS + COVERAGE_HALF_MS,
    pricingVersion: null,
    revision: 1,
    ...overrides,
  };
}

/** One usage-bearing Claude assistant turn, as `~/.claude/projects/<project>/<session>.jsonl`. */
function writeClaudeTranscript(root: string): void {
  const dir = join(root, 'app-project');
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({
    parentUuid: null, isSidechain: false, userType: 'external', cwd: sandbox,
    sessionId: CLAUDE_SESSION, version: '2.0.14',
    message: {
      id: 'msg_01AbCdEfGhIjKlMnOpQrStUv', type: 'message', role: 'assistant',
      model: 'claude-sonnet-4-5-20250929',
      content: [{ type: 'text', text: 'done' }],
      stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 4, cache_creation_input_tokens: 1_234, cache_read_input_tokens: 45_678, output_tokens: 321 },
    },
    requestId: 'req_011CTAbCdEfGhIjKlMnOpQr', type: 'assistant',
    uuid: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a', timestamp: TURN_AT,
  });
  writeFileSync(join(dir, `${CLAUDE_SESSION}.jsonl`), `${line}\n`);
}

/** One Codex rollout with a session_meta head and one token_count event. */
function writeCodexRollout(root: string): void {
  const dir = join(root, '2026', '01', '01');
  mkdirSync(dir, { recursive: true });
  const lines = [
    { timestamp: TURN_AT, type: 'session_meta', payload: { id: CODEX_THREAD, cwd: sandbox } },
    {
      timestamp: TURN_AT, type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: 12_345, cached_input_tokens: 9_876, output_tokens: 432, reasoning_output_tokens: 204, total_tokens: 12_777 },
          last_token_usage: { input_tokens: 12_345, cached_input_tokens: 9_876, output_tokens: 432, reasoning_output_tokens: 204, total_tokens: 12_777 },
        },
      },
    },
  ];
  writeFileSync(
    join(dir, `rollout-2026-01-01T00-00-00-${CODEX_THREAD}.jsonl`),
    lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
  );
}

function freshDir(name: string): string {
  const dir = join(sandbox, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('usage import worker composition: load order (review finding 5)', () => {
  it('fails on the tsyringe polyfill check when reflect-metadata is not loaded first', () => {
    // `jest.setup.ts` loads `@ptah-extension/shared/testing`, whose tsyringe
    // test container imports the polyfill, so remove it for this case only.
    const getMetadata: unknown = Reflect.get(Reflect, 'getMetadata');
    Reflect.deleteProperty(Reflect, 'getMetadata');
    try {
      jest.isolateModules(() => {
        expect(() => jest.requireActual(COMPOSITION)).toThrow(/reflect polyfill/);
      });
    } finally {
      if (getMetadata !== undefined) Reflect.set(Reflect, 'getMetadata', getMetadata);
    }
  });

  it('loads the @injectable graph once reflect-metadata is loaded', () => {
    jest.requireActual('reflect-metadata');
    jest.isolateModules(() => {
      const module = jest.requireActual<CompositionModule>(COMPOSITION);
      expect(typeof module.composeUsageImport).toBe('function');
      expect(typeof module.createUsageImportCompose({ openDatabase: openNodeSqlite })).toBe('function');
    });
  });

  it('never loads electron', () => {
    jest.isolateModules(() => {
      jest.doMock('electron', () => {
        throw new Error('electron must not load in the usage import worker');
      });
      try {
        expect(() => jest.requireActual(COMPOSITION)).not.toThrow();
      } finally {
        jest.dontMock('electron');
      }
    });
  });
});

describe('usage import worker composition: compose', () => {
  it('opens its own connection on a migrated DB with wal_autocheckpoint = 0 and closes it', async () => {
    const dbPath = join(freshDir('compose'), 'sessions.sqlite');
    await migrateAsMain(dbPath);

    const { composition, logger, instrumented } = await composeWorker(dbPath, snapshot({}));

    expect(composition.database.pragma('wal_autocheckpoint')).toEqual([{ wal_autocheckpoint: 0 }]);
    expect(composition.database.pragma('journal_mode')).toEqual([{ journal_mode: 'wal' }]);
    // Main migrated first, so the worker's runner applied nothing.
    expect(logger.messages).toContain('[persistence-sqlite] migrations up to date');
    expect(instrumented).toHaveBeenCalledTimes(1);

    try {
      // With no roots and an empty home, the pass completes without throwing.
      const outcome = await runFirstPass(composition);
      expect(outcome.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      composition.close();
    }
    expect(() => composition.database.pragma('wal_autocheckpoint')).toThrow();
  });

  it('rejects when the connection cannot be opened', async () => {
    const { createUsageImportCompose } = loadComposition();
    const compose = createUsageImportCompose({
      openDatabase: () => {
        throw new Error('cannot open');
      },
    });
    await expect(
      compose(join(freshDir('broken'), 'sessions.sqlite'), { current: () => snapshot({}) },
        createLogger(), { instrumentCursorStore: (store) => store }),
    ).rejects.toThrow('cannot open');
  });
});

describe('usage import worker composition: host root coverage', () => {
  function finalStates(statuses: ComposedWorker['statuses']): Record<string, string | undefined> {
    const states: Record<string, string | undefined> = {};
    for (const { sourceId, patch } of statuses) {
      if (sourceId === 'claude-jsonl' || sourceId === 'codex-rollout') states[sourceId] = patch.state;
    }
    return states;
  }

  it('reports an empty, completely covered listing as missing', async () => {
    const dbPath = join(freshDir('coverage-complete'), 'sessions.sqlite');
    await migrateAsMain(dbPath);
    const { composition, statuses } = await composeWorker(dbPath, snapshot({}));
    await runFirstPass(composition).finally(() => composition.close());
    expect(finalStates(statuses)).toEqual({ 'claude-jsonl': 'missing', 'codex-rollout': 'missing' });
  });

  it.each([
    ['codex', { claude: 'complete', codex: 'partial' }, { 'claude-jsonl': 'missing', 'codex-rollout': 'importing' }],
    ['claude', { claude: 'partial', codex: 'complete' }, { 'claude-jsonl': 'importing', 'codex-rollout': 'missing' }],
  ] as const)('passes partial %s coverage from the host to reconciliation', async (_name, coverage, expected) => {
    const dbPath = join(freshDir(`coverage-${_name}`), 'sessions.sqlite');
    await migrateAsMain(dbPath);
    const { composition, statuses } = await composeWorker(dbPath, snapshot({ coverage }));
    await runFirstPass(composition).finally(() => composition.close());
    // A partial listing is never reported missing or caught up for that provider only.
    expect(finalStates(statuses)).toEqual(expected);
  });
});

describe('usage import worker composition: dedupe against live rows', () => {
  it('adds no billable row for a Claude turn already recorded live by sdk-owner', async () => {
    const dir = freshDir('w5-claude');
    const dbPath = join(dir, 'sessions.sqlite');
    const claudeRoot = join(dir, 'claude-projects');
    writeClaudeTranscript(claudeRoot);
    await migrateAsMain(dbPath, [
      liveContribution({
        sessionId: CLAUDE_SESSION, producer: 'sdk-owner', runId: 'run-claude', providerId: 'claude',
        modelId: 'claude-sonnet-4-5-20250929', eventKey: 'live:claude:1',
      }),
    ]);

    const { composition, commits } = await composeWorker(dbPath, snapshot({ claudeRoots: [claudeRoot] }));
    const outcome = await runFirstPass(composition).finally(() => composition.close());

    expect(outcome.changed).toBe(true);
    expect(commits.count).toBeGreaterThan(0);
    // The transcript turn was imported (as canonical `anthropic`) and demoted at write time.
    expect(countRows(dbPath, 'claude')).toEqual({ liveBillable: 1, replay: 0, replayBillable: 0 });
    expect(countRows(dbPath, 'anthropic')).toEqual({ liveBillable: 0, replay: 1, replayBillable: 0 });
    expect(totalRows(dbPath)).toBe(2);
  });

  it('adds no billable row for a Codex rollout whose thread has a codex-checkpoint row', async () => {
    const dir = freshDir('w5-codex');
    const dbPath = join(dir, 'sessions.sqlite');
    const codexRoot = join(dir, 'codex-sessions');
    writeCodexRollout(codexRoot);
    await migrateAsMain(dbPath, [
      liveContribution({
        sessionId: 'ptah-session-1', producer: 'codex-checkpoint', runId: CODEX_THREAD, providerId: 'codex',
        modelId: 'gpt-5-codex', eventKey: 'live:codex:1', nativeThreadId: CODEX_THREAD,
        inputTokens: 2_469, outputTokens: 432, cacheReadTokens: 9_876, cacheWriteTokens: null,
      }),
    ]);

    const { composition, commits } = await composeWorker(dbPath, snapshot({ codexRoots: [legacyCodexRoot(codexRoot)] }));
    const outcome = await runFirstPass(composition).finally(() => composition.close());

    expect(outcome.changed).toBe(true);
    expect(commits.count).toBeGreaterThan(0);
    // The rollout was imported (as canonical `openai-codex`) and demoted at write time.
    expect(countRows(dbPath, 'codex')).toEqual({ liveBillable: 1, replay: 0, replayBillable: 0 });
    expect(countRows(dbPath, 'openai-codex')).toEqual({ liveBillable: 0, replay: 1, replayBillable: 0 });
    expect(totalRows(dbPath)).toBe(2);
  });
});
