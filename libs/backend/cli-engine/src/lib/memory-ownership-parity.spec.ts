/**
 * Host parity harness for bot memory ownership (TASK_2026_2391 batch B8c).
 *
 * Composes the memory ownership services the way each host does and runs the
 * same capture / recall / foreign-get scenario against a copy of one seeded
 * database:
 * - Electron path: SQLITE_DB_PATH -> registerPersistenceSqliteServices ->
 *   registerMemoryCuratorServices -> registerBotsServices.
 * - CLI path: PTAH_DB_PATH -> registerThothLibraries -> registerBotsServices.
 *
 * Doubles: SDK callback registries, workspace and file-system providers,
 * tracer, compaction registry and CURATOR_LLM are bound before registration.
 * TRANSCRIPT_READER and EMBEDDER are bound after registration because the
 * registrars bind those tokens themselves (embedder rejects -> BM25 only).
 *
 * Also covered: case 4 (B at W2 -> ROOT_RULE_VIOLATION on both hosts), the
 * stale host (CLI deletes A with purge through the bots application while an
 * Electron container stays open), and CLI fallback case 6 (curator
 * registration forced to fail at CORPUS_STORE), the delete matrix (memory
 * keep / purge x history keep / purge, zero history), a history participant
 * reporting history (BOT_RETENTION_UNAVAILABLE), rollback when the memory
 * purge hook throws after its statements, and archive / restore.
 *
 * Vec rows: sqlite-vec loads in this harness, but the disabled embedder
 * writes no vectors, so `memory_chunks_vec` stays empty and is only probed.
 * Nothing from the plan's case list remains unwritten.
 */
import 'reflect-metadata';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import type { DependencyContainer } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { SDK_TOKENS, registerSdkServices } from '@ptah-extension/agent-sdk';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  createAdmittedBotAccess,
  type IMemoryOwnerResolver,
  type IBotMemoryAccess,
  type IBotMemoryAdmission,
  type IBotSessionAssociation,
} from '@ptah-extension/memory-contracts';
import {
  MEMORY_TOKENS,
  MemoryBotRetentionParticipant,
  MemoryOwnerResolver,
  MemorySearchService,
  MemoryStore,
  registerMemoryCuratorServices,
  type MemoryTriggerService,
  type ObservationQueueStore,
  type TaskEndCurateOutcome,
} from '@ptah-extension/memory-curator';
import {
  PERSISTENCE_TOKENS,
  registerPersistenceSqliteServices,
  type SqliteBotRepository,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import {
  BOTS_TOKENS,
  BotDomainError,
  registerBotsServices,
  type BotApplicationService,
  type BotRetentionParticipant,
} from '@ptah-extension/bots';
import type { BotDefinitionV2 } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { registerThothLibraries } from './thoth/register-thoth-libraries';

// Keep real registration, but do not start unrelated background jobs.
jest.mock('@ptah-extension/task-specs', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/task-specs')>(
    '@ptah-extension/task-specs',
  ),
  startTaskSpecsIndex: jest.fn<
    ReturnType<typeof import('@ptah-extension/task-specs').startTaskSpecsIndex>,
    Parameters<typeof import('@ptah-extension/task-specs').startTaskSpecsIndex>
  >(() => ({ dispose: (): void => undefined })),
}));
jest.mock('@ptah-extension/session-organization', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/session-organization')>(
    '@ptah-extension/session-organization',
  ),
  startSessionOrganization: jest.fn<
    ReturnType<
      typeof import('@ptah-extension/session-organization').startSessionOrganization
    >,
    Parameters<
      typeof import('@ptah-extension/session-organization').startSessionOrganization
    >
  >(() => ({ dispose: (): void => undefined })),
}));

const BOT_A = '0a000000-0000-4000-8000-00000000000a';
const BOT_B = '0b000000-0000-4000-8000-00000000000b';
const BOT_C = '0c000000-0000-4000-8000-00000000000c';
const SESSION_A = 'parity-session-a';
const SESSION_B = 'parity-session-b';
const FACT_SUBJECT = 'parity zebra subject';
const FACT_CONTENT = 'The parity harness remembers the zebra fact.';

let tmp: string;
let w1: string;
let pristine: string;
let shared: string;

function definition(
  id: string,
  scope: BotDefinitionV2['scope'],
  memoryScope: BotDefinitionV2['memoryScope'],
): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id,
    revision: 1,
    name: `Parity ${id.slice(0, 2)}`,
    description: '',
    instructions: 'Review carefully',
    scope,
    runtime: { kind: 'default' },
    memoryScope,
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    enabled: false,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    origin: { kind: 'manual' },
  };
}

function registry(): { register: () => () => void } {
  return { register: () => (): void => undefined };
}

/** Doubles every host needs before registration. */
function baseContainer(): DependencyContainer {
  const c = rootContainer.createChildContainer();
  c.registerInstance(TOKENS.LOGGER, createMockLogger());
  c.registerInstance(PLATFORM_TOKENS.TRACER, {
    startSpan: <T>(_n: string, _o: unknown, fn: () => T): T => fn(),
  });
  c.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    getWorkspaceFolders: () => [w1],
    getWorkspaceRoot: () => w1,
    getConfiguration: <T>(_section: string, key: string, def?: T) =>
      (typeof key === 'string' && key.endsWith('enabled') ? true : def) as T,
    onDidChangeConfiguration: () => ({ dispose: (): void => undefined }),
    onDidChangeWorkspaceFolders: () => ({ dispose: (): void => undefined }),
  });
  c.registerInstance(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, {
    exists: async () => false,
    readFile: async () => '',
  });
  for (const token of [
    SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY,
    SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_STOP_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_TOOL_FAILURE_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_SESSION_END_HOOK_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_SESSION_START_CALLBACK_REGISTRY,
    SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
    MEMORY_CONTRACT_TOKENS.COMPACTION_CALLBACK_REGISTRY,
  ]) {
    c.registerInstance(token, registry());
  }
  // Bot delete reads only the repository and retention participants; the
  // application's source, catalog and workspace ports stay inert.
  c.registerInstance(BOTS_TOKENS.SOURCE_READER, {});
  c.registerInstance(BOTS_TOKENS.CATALOG, {});
  c.registerInstance(BOTS_TOKENS.WORKSPACE_AUTHORIZATION, {});
  // Knowledge agents are not exercised; their SDK collaborators stay inert.
  c.registerInstance(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, {});
  c.registerInstance(SDK_TOKENS.SDK_MODEL_SERVICE, {});
  c.registerInstance(SDK_TOKENS.SDK_JSONL_READER, {
    read: async () => '',
  });
  c.registerInstance(SDK_TOKENS.SDK_CURATOR_RATE_LIMIT, {
    tryAcquire: (_key: string, limit: number) => ({
      allowed: true,
      limit,
      resetAt: 0,
      usedThisWindow: 0,
    }),
  });
  c.registerInstance(MEMORY_TOKENS.CURATOR_LLM, {
    extract: async () => ({
      status: 'extracted',
      drafts: [
        {
          kind: 'fact',
          subject: FACT_SUBJECT,
          content: FACT_CONTENT,
          salienceHint: 0.8,
        },
      ],
    }),
    resolve: async (drafts: ReadonlyArray<Record<string, unknown>>) =>
      drafts.map((d) => ({ ...d, mergeTargetId: null })),
  });
  return c;
}

/** Doubles the registrars bind themselves; bound after registration. */
function bindLateDoubles(c: DependencyContainer): void {
  c.registerInstance(PERSISTENCE_TOKENS.EMBEDDER, {
    dim: 384,
    modelId: 'parity-stub',
    embed: async () => {
      throw new Error('parity embedder disabled');
    },
    dispose: async () => undefined,
  });
  c.registerInstance(MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER, {
    read: async () =>
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'Remember the zebra fact.' },
      }) + '\n',
  });
}

async function open(c: DependencyContainer): Promise<void> {
  await c
    .resolve<SqliteConnectionService>(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    .openAndMigrate();
}

function logger(c: DependencyContainer): Logger {
  return c.resolve<Logger>(TOKENS.LOGGER);
}

async function composeElectronPath(
  dbPath: string,
): Promise<DependencyContainer> {
  const c = baseContainer();
  c.registerInstance(PERSISTENCE_TOKENS.SQLITE_DB_PATH, dbPath);
  registerPersistenceSqliteServices(c, logger(c));
  registerMemoryCuratorServices(c, logger(c));
  registerBotsServices(c);
  bindLateDoubles(c);
  await open(c);
  return c;
}

/**
 * Makes `register` throw once for `failAt`, as a curator registrar failure
 * part-way through would (same technique as register-thoth-libraries.spec).
 */
function failOnceAt(c: DependencyContainer, failAt: unknown): () => void {
  const realRegister = c.register.bind(c) as (
    a: unknown,
    b: unknown,
    o?: unknown,
  ) => DependencyContainer;
  let failed = false;
  const spy = jest.spyOn(c, 'register').mockImplementation(((
    token: unknown,
    provider: unknown,
    options?: unknown,
  ) => {
    if (token === failAt && !failed) {
      failed = true;
      throw new Error('injected curator failure');
    }
    return realRegister(token, provider, options);
  }) as typeof c.register);
  return () => spy.mockRestore();
}

function registerCliLibraries(
  c: DependencyContainer,
  dbPath: string,
  failCuratorAt?: unknown,
): void {
  const previous = process.env['PTAH_DB_PATH'];
  process.env['PTAH_DB_PATH'] = dbPath;
  const restoreRegister =
    failCuratorAt === undefined ? undefined : failOnceAt(c, failCuratorAt);
  try {
    expect(() => registerThothLibraries(c, logger(c))).not.toThrow();
  } finally {
    restoreRegister?.();
    if (previous === undefined) delete process.env['PTAH_DB_PATH'];
    else process.env['PTAH_DB_PATH'] = previous;
  }
}

async function composeCliPath(
  dbPath: string,
  failCuratorAt?: unknown,
): Promise<DependencyContainer> {
  const c = baseContainer();
  registerCliLibraries(c, dbPath, failCuratorAt);
  registerBotsServices(c);
  bindLateDoubles(c);
  await open(c);
  return c;
}

async function teardown(c: DependencyContainer): Promise<void> {
  if (c.isRegistered(MEMORY_TOKENS.MEMORY_TRIGGER_SERVICE, true)) {
    c.resolve<MemoryTriggerService>(
      MEMORY_TOKENS.MEMORY_TRIGGER_SERVICE,
    ).stop();
  }
  if (c.isRegistered(MEMORY_TOKENS.OBSERVATION_QUEUE_STORE, true)) {
    await c
      .resolve<ObservationQueueStore>(MEMORY_TOKENS.OBSERVATION_QUEUE_STORE)
      .flush();
  }
  c.resolve<SqliteConnectionService>(
    PERSISTENCE_TOKENS.SQLITE_CONNECTION,
  ).close();
}

function restoreShared(): void {
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(shared + suffix, { force: true, maxRetries: 5 });
  }
  copyFileSync(pristine, shared);
}

/** Replaces run-specific values so results from both hosts compare equal. */
function normalise<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value)
      .replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<ULID>')
      .replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        (m) => ([BOT_A, BOT_B, BOT_C].includes(m) ? m : '<UUID>'),
      )
      .replace(/\b1\d{12}\b/g, '<EPOCH>'),
  ) as T;
}

function db(c: DependencyContainer): {
  prepare: (sql: string) => { all: (...a: unknown[]) => unknown[] };
} {
  return (
    c.resolve<SqliteConnectionService>(
      PERSISTENCE_TOKENS.SQLITE_CONNECTION,
    ) as unknown as {
      db: {
        prepare: (sql: string) => { all: (...a: unknown[]) => unknown[] };
      };
    }
  ).db;
}

/** The `MemoryOwnershipError` / `BotDomainError` code a call fails with. */
async function codeOf(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (error: unknown) {
    if (
      error instanceof MemoryOwnershipError ||
      error instanceof BotDomainError
    )
      return error.code;
    throw error;
  }
  return undefined;
}

function ownedRows(c: DependencyContainer, botId: string): unknown[] {
  return db(c)
    .prepare(
      'SELECT id, owner_bot_id, workspace_root FROM memories WHERE owner_bot_id = ? ORDER BY id',
    )
    .all(botId);
}

function ownedWrite(): Parameters<IBotMemoryAccess['upsertOwned']>[1] {
  return {
    workspaceFingerprint: 'parity-fingerprint',
    workspaceRoot: w1,
    subject: 'parity stale subject',
    content: 'Stale host write.',
    tier: 'recall',
    kind: 'fact',
    pinned: false,
  };
}

const SESSION_PLAIN = 'parity-session-plain';
type Retention = { memory: 'keep' | 'purge'; history: 'keep' | 'purge' };

/** A's owned rows: memories, chunks and owned FTS by chunk rowid, queue. */
function rowsOfA(c: DependencyContainer, chunkRowids: number[]) {
  const d = db(c);
  const ids = JSON.stringify(chunkRowids);
  return {
    memories: d
      .prepare('SELECT id FROM memories WHERE owner_bot_id = ? ORDER BY id')
      .all(BOT_A),
    chunks: d
      .prepare(
        'SELECT rowid FROM memory_chunks WHERE rowid IN (SELECT value FROM json_each(?)) ORDER BY rowid',
      )
      .all(ids),
    ownedFts: d
      .prepare(
        'SELECT rowid FROM memory_chunks_owned_fts WHERE rowid IN (SELECT value FROM json_each(?)) ORDER BY rowid',
      )
      .all(ids),
    queue: d
      .prepare(
        'SELECT id FROM observation_queue WHERE owner_bot_id = ? ORDER BY id',
      )
      .all(BOT_A),
  };
}

/** Every row that is not A's, compared byte for byte around a delete. */
function othersSnapshot(c: DependencyContainer, chunkRowids: number[]) {
  const d = db(c);
  const ids = JSON.stringify(chunkRowids);
  return {
    memories: d
      .prepare('SELECT * FROM memories WHERE owner_bot_id IS NOT ? ORDER BY id')
      .all(BOT_A),
    chunks: d
      .prepare(
        'SELECT * FROM memory_chunks WHERE rowid NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid',
      )
      .all(ids),
    fts: d
      // External-content index: read its matches, not the mirrored content.
      .prepare(
        "SELECT rowid FROM memory_chunks_fts WHERE memory_chunks_fts MATCH 'zebra' ORDER BY rowid",
      )
      .all(),
    ownedFts: d
      .prepare(
        'SELECT rowid, text FROM memory_chunks_owned_fts WHERE rowid NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid',
      )
      .all(ids),
    queue: d
      .prepare(
        'SELECT * FROM observation_queue WHERE owner_bot_id IS NOT ? ORDER BY id',
      )
      .all(BOT_A),
  };
}

/**
 * Delete-cell setup: A's owned memory through the capture entry, B's owned
 * and an unowned memory, a second queued A observation (plus a B and an
 * ordinary row), and a warm A recall on an admitted handle.
 */
async function prepareCell(c: DependencyContainer) {
  const trigger = c.resolve<MemoryTriggerService>(
    MEMORY_TOKENS.MEMORY_TRIGGER_SERVICE,
  );
  const outcomes = [
    await trigger.curateSessionForTaskEnd(SESSION_A, w1),
    await trigger.curateSessionForTaskEnd(SESSION_B, w1),
    await trigger.curateSessionForTaskEnd(SESSION_PLAIN, w1),
  ];
  const queue = c.resolve<ObservationQueueStore>(
    MEMORY_TOKENS.OBSERVATION_QUEUE_STORE,
  );
  const observation = (sessionId: string) => ({
    sessionId,
    workspaceRoot: w1,
    kind: 'user-prompt' as const,
    userPrompt: 'Second zebra observation.',
  });
  queue.enqueue(observation(SESSION_A), {
    kind: 'bot',
    actingBotId: BOT_A,
    ownerBotId: BOT_A,
    root: w1,
  });
  queue.enqueue(observation(SESSION_B), {
    kind: 'bot',
    actingBotId: BOT_B,
    ownerBotId: BOT_B,
    root: w1,
  });
  queue.enqueue(observation(SESSION_PLAIN));
  queue.flush();
  const access = c.resolve<IBotMemoryAccess>(
    MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
  );
  const accessA = c
    .resolve<IBotMemoryAdmission>(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION)
    .admit({ botId: BOT_A, runRoot: w1, requested: { root: w1 } });
  const warm = (await access.search(accessA, 'zebra')).hits.length;
  const chunkRowids = (
    db(c)
      .prepare(
        'SELECT c.rowid AS rowid FROM memory_chunks c JOIN memories m ON m.id = c.memory_id WHERE m.owner_bot_id = ? ORDER BY c.rowid',
      )
      .all(BOT_A) as Array<{ rowid: number }>
  ).map((r) => r.rowid);
  return { outcomes, access, accessA, warm, chunkRowids };
}

function counts(rows: Record<string, unknown[]>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(rows).map(([k, v]) => [k, v.length]),
  );
}

function application(c: DependencyContainer): BotApplicationService {
  return c.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION);
}

function isLive(c: DependencyContainer, id: string): boolean {
  return (
    c
      .resolve<SqliteBotRepository>(PERSISTENCE_TOKENS.BOT_REPOSITORY)
      .findLiveById(id) !== null
  );
}

/** The vec table probe: a count when sqlite-vec loaded, else the reason. */
function vecRows(c: DependencyContainer): number | string {
  try {
    const [row] = db(c)
      .prepare('SELECT count(*) AS n FROM memory_chunks_vec')
      .all() as Array<{ n: number }>;
    return row?.n ?? 0;
  } catch {
    // Probe only: an unloaded vec extension makes the table unreadable.
    return 'vec unavailable';
  }
}

async function runDeleteCell(
  compose: (dbPath: string) => Promise<DependencyContainer>,
  retention: Retention,
): Promise<Record<string, unknown>> {
  restoreShared();
  const c = await compose(shared);
  try {
    const cell = await prepareCell(c);
    const before = rowsOfA(c, cell.chunkRowids);
    const othersBefore = othersSnapshot(c, cell.chunkRowids);
    const vecBefore = vecRows(c);
    const result = await application(c).delete({
      id: BOT_A,
      expectedRevision: 1,
      retention,
    });
    const after = rowsOfA(c, cell.chunkRowids);
    return normalise({
      outcomes: cell.outcomes.map((o) => o.kind),
      warm: cell.warm,
      before: counts(before),
      vec: { before: vecBefore, after: vecRows(c) },
      result,
      after: counts(after),
      othersUnchanged:
        JSON.stringify(othersSnapshot(c, cell.chunkRowids)) ===
        JSON.stringify(othersBefore),
      othersCounts: counts(othersBefore),
      live: isLive(c, BOT_A),
      recall: await codeOf(() => cell.access.search(cell.accessA, 'zebra')),
    });
  } finally {
    await teardown(c);
  }
}

async function runScenario(
  compose: (dbPath: string) => Promise<DependencyContainer>,
): Promise<Record<string, unknown>> {
  restoreShared();
  const c = await compose(shared);
  try {
    const trigger = c.resolve<MemoryTriggerService>(
      MEMORY_TOKENS.MEMORY_TRIGGER_SERVICE,
    );
    const outcome: TaskEndCurateOutcome = await trigger.curateSessionForTaskEnd(
      SESSION_A,
      w1,
    );
    const rows = db(c)
      .prepare('SELECT id, owner_bot_id FROM memories ORDER BY id')
      .all() as Array<{ id: string; owner_bot_id: string | null }>;
    const admission = c.resolve<IBotMemoryAdmission>(
      MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
    );
    const access = c.resolve<IBotMemoryAccess>(
      MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
    );
    const accessA = admission.admit({
      botId: BOT_A,
      runRoot: w1,
      requested: { root: w1 },
    });
    const accessB = admission.admit({
      botId: BOT_B,
      runRoot: w1,
      requested: { root: w1 },
    });
    const recall = await access.search(accessA, 'zebra');
    const ownedId = rows[0]?.id ?? 'missing';
    const foreignGet = access.getById(accessB, ownedId);
    return normalise({
      outcome,
      rows,
      recall: recall.hits.map((h) => ({
        memoryId: h.memoryId,
        subject: h.subject,
        content: h.content,
        tier: h.tier,
      })),
      foreignGet,
    });
  } finally {
    await teardown(c);
  }
}

describe('memory ownership host parity', () => {
  beforeAll(async () => {
    tmp = mkdtempSync(join(os.tmpdir(), 'ptah-memory-parity-'));
    w1 = join(tmp, 'w1');
    mkdirSync(w1);
    writeFileSync(join(w1, 'README.md'), 'parity workspace\n');
    pristine = join(tmp, 'pristine.db');
    shared = join(tmp, 'shared.db');

    const seed = await composeElectronPath(pristine);
    try {
      const repo = seed.resolve<SqliteBotRepository>(
        PERSISTENCE_TOKENS.BOT_REPOSITORY,
      );
      repo.save(definition(BOT_A, { kind: 'user' }, { kind: 'private' }), null);
      repo.save(
        definition(
          BOT_B,
          { kind: 'workspace', workspaceRoot: w1 },
          { kind: 'private' },
        ),
        null,
      );
      repo.save(
        definition(
          BOT_C,
          { kind: 'workspace', workspaceRoot: w1 },
          { kind: 'workspace', workspaceRoot: w1 },
        ),
        null,
      );
      const association = seed.resolve<IBotSessionAssociation>(
        MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION,
      );
      await association.registerRoot({
        sessionId: SESSION_A,
        botId: BOT_A,
        workspaceRoot: w1,
      });
      await association.registerRoot({
        sessionId: SESSION_B,
        botId: BOT_B,
        workspaceRoot: w1,
      });
      // Fold the WAL into the main file before it is copied.
      db(seed).prepare('PRAGMA wal_checkpoint(TRUNCATE)').all();
    } finally {
      await teardown(seed);
    }
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  });

  it('resolves the SDK prompt injector with the CLI memory reader and lister', async () => {
    const c = baseContainer();
    try {
      const subscribe = () => ({ dispose: jest.fn() });
      c.registerInstance(TOKENS.CONFIG_MANAGER, { watch: subscribe });
      c.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, {
        onDidChange: subscribe,
      });
      // The CLI registers the SDK before the Thoth libraries.
      registerSdkServices(c, logger(c));
      registerCliLibraries(c, join(tmp, 'prompt.db'));
      bindLateDoubles(c);

      expect(c.resolve(SDK_TOKENS.SDK_MEMORY_PROMPT_INJECTOR)).toMatchObject({
        memoryReader: expect.any(MemorySearchService),
        memoryLister: expect.any(MemoryStore),
      });
    } finally {
      await c.dispose();
    }
  });

  it('both hosts resolve the same implementation types for the owner tokens; MEMORY_OWNER_RESOLVER is MemoryOwnerResolver on both', async () => {
    const tokens = [
      MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
      MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
      MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
      MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION,
      MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS,
    ];
    const types: string[][] = [];
    for (const compose of [composeElectronPath, composeCliPath]) {
      restoreShared();
      const c = await compose(shared);
      try {
        expect(
          c.resolve(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER),
        ).toBeInstanceOf(MemoryOwnerResolver);
        types.push([
          ...tokens.map((t) => (c.resolve(t) as object).constructor.name),
          ...c
            .resolveAll<object>(BOTS_TOKENS.RETENTION_PARTICIPANT)
            .map((p) => p.constructor.name)
            .sort(),
        ]);
      } finally {
        await teardown(c);
      }
    }
    expect(types[0]).toEqual(types[1]);
    expect(types[0]).toContain('MemoryOwnerResolver');
  });

  it('captures, recalls and hides a bot-owned memory identically on both hosts', async () => {
    const electron = await runScenario(composeElectronPath);
    const cli = await runScenario(composeCliPath);

    expect(electron['outcome']).toMatchObject({
      kind: 'ran',
      counts: { created: 1 },
    });
    expect(electron['rows']).toEqual([{ id: '<ULID>', owner_bot_id: BOT_A }]);
    expect(electron['recall']).toEqual([
      expect.objectContaining({ subject: FACT_SUBJECT }),
    ]);
    expect(electron['foreignGet']).toBeNull();
    expect(cli).toEqual(electron);
  });

  it('case 4: refuses workspace bot B at W2 with ROOT_RULE_VIOLATION on both hosts and leaves its owned rows unchanged', async () => {
    const w2 = join(tmp, 'w2');
    mkdirSync(w2, { recursive: true });
    const results: Array<Record<string, unknown>> = [];
    for (const compose of [composeElectronPath, composeCliPath]) {
      restoreShared();
      const c = await compose(shared);
      try {
        const before = ownedRows(c, BOT_B);
        const admission = c.resolve<IBotMemoryAdmission>(
          MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
        );
        const code = await codeOf(() =>
          admission.admit({
            botId: BOT_B,
            runRoot: w2,
            requested: { root: w2 },
          }),
        );
        results.push({ code, before, after: ownedRows(c, BOT_B) });
      } finally {
        await teardown(c);
      }
    }
    expect(results[0]).toEqual({
      code: 'ROOT_RULE_VIOLATION',
      before: [],
      after: [],
    });
    expect(results[1]).toEqual(results[0]);
  });

  it('stale host: after a CLI container deletes A with memory purge, the open Electron container refuses A with OWNER_NOT_LIVE', async () => {
    restoreShared();
    const electron = await composeElectronPath(shared);
    try {
      const trigger = electron.resolve<MemoryTriggerService>(
        MEMORY_TOKENS.MEMORY_TRIGGER_SERVICE,
      );
      await expect(
        trigger.curateSessionForTaskEnd(SESSION_A, w1),
      ).resolves.toMatchObject({ kind: 'ran', counts: { created: 1 } });
      const access = electron.resolve<IBotMemoryAccess>(
        MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
      );
      const accessA = electron
        .resolve<IBotMemoryAdmission>(
          MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
        )
        .admit({ botId: BOT_A, runRoot: w1, requested: { root: w1 } });
      // Warm recall on the stale host before the other host deletes A.
      expect((await access.search(accessA, 'zebra')).hits).toHaveLength(1);

      const cli = await composeCliPath(shared);
      try {
        const removed = await cli
          .resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION)
          .delete({
            id: BOT_A,
            expectedRevision: 1,
            retention: { memory: 'purge', history: 'keep' },
          });
        expect(removed).toMatchObject({
          id: BOT_A,
          tombstoned: true,
          removed: { memory: 1 },
        });
      } finally {
        await teardown(cli);
      }

      expect(ownedRows(electron, BOT_A)).toEqual([]);
      expect(await codeOf(() => access.search(accessA, 'zebra'))).toBe(
        'OWNER_NOT_LIVE',
      );
      expect(
        await codeOf(() => access.upsertOwned(accessA, ownedWrite())),
      ).toBe('OWNER_NOT_LIVE');
      // The refused write cached nothing and wrote nothing.
      expect(ownedRows(electron, BOT_A)).toEqual([]);
    } finally {
      await teardown(electron);
    }
  });

  it('case 6: CLI fallback with curator registration forced to fail refuses owned access, resolver, admission and bot delete', async () => {
    restoreShared();
    const c = await composeCliPath(shared, MEMORY_TOKENS.CORPUS_STORE);
    try {
      const access = c.resolve<IBotMemoryAccess>(
        MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
      );
      const admission = c.resolve<IBotMemoryAdmission>(
        MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
      );
      const resolver = c.resolve<IMemoryOwnerResolver>(
        MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
      );
      expect(resolver).not.toBeInstanceOf(MemoryOwnerResolver);
      const accessA = createAdmittedBotAccess({
        principalBotId: BOT_A,
        partition: { kind: 'owned', ownerBotId: BOT_A, root: w1 },
        runRoot: w1,
      });

      const codes = {
        search: await codeOf(() => access.search(accessA, 'zebra')),
        upsertOwned: await codeOf(() =>
          access.upsertOwned(accessA, ownedWrite()),
        ),
        resolver: await codeOf(() => resolver.resolveForSession(SESSION_A, w1)),
        admission: await codeOf(() =>
          admission.admit({
            botId: BOT_A,
            runRoot: w1,
            requested: { root: w1 },
          }),
        ),
        delete: await codeOf(() =>
          c.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION).delete({
            id: BOT_A,
            expectedRevision: 1,
            retention: { memory: 'purge', history: 'keep' },
          }),
        ),
      };
      expect(codes).toEqual({
        search: 'MEMORY_UNAVAILABLE',
        upsertOwned: 'MEMORY_UNAVAILABLE',
        resolver: 'MEMORY_UNAVAILABLE',
        admission: 'MEMORY_UNAVAILABLE',
        delete: 'BOT_RETENTION_UNAVAILABLE',
      });
      const participants = c.resolveAll<BotRetentionParticipant>(
        BOTS_TOKENS.RETENTION_PARTICIPANT,
      );
      expect(participants.length).toBeGreaterThan(0);
      // The refused delete left A in place.
      expect(
        c
          .resolve<SqliteBotRepository>(PERSISTENCE_TOKENS.BOT_REPOSITORY)
          .findLiveById(BOT_A),
      ).not.toBeNull();
    } finally {
      await teardown(c);
    }
  });

  it.each<[string, Retention]>([
    ['memory keep, history keep', { memory: 'keep', history: 'keep' }],
    ['memory keep, history purge', { memory: 'keep', history: 'purge' }],
    ['memory purge, history keep', { memory: 'purge', history: 'keep' }],
    ['memory purge, history purge', { memory: 'purge', history: 'purge' }],
  ])(
    'delete matrix (%s, zero history): same outcome on both hosts; others byte-identical; A refused',
    async (_name, retention) => {
      const electron = await runDeleteCell(composeElectronPath, retention);
      const cli = await runDeleteCell(composeCliPath, retention);
      const purge = retention.memory === 'purge';

      expect(electron).toMatchObject({
        outcomes: ['ran', 'ran', 'ran'],
        warm: 1,
        before: { memories: 1, queue: 1 },
        result: {
          id: BOT_A,
          tombstoned: true,
          removed: { memory: purge ? 1 : 0 },
        },
        othersUnchanged: true,
        // B's owned and one unowned memory, so "unchanged" is not vacuous.
        othersCounts: {
          memories: 2,
          chunks: 2,
          fts: 1,
          ownedFts: 1,
          queue: 2,
        },
        // sqlite-vec loads here; the disabled embedder writes no vectors.
        vec: { before: 0, after: 0 },
        live: false,
        recall: 'OWNER_NOT_LIVE',
      });
      const before = electron['before'] as Record<string, number>;
      expect(before['chunks']).toBeGreaterThan(0);
      expect(before['ownedFts']).toBe(before['chunks']);
      expect(electron['after']).toEqual(
        purge ? { memories: 0, chunks: 0, ownedFts: 0, queue: 0 } : before,
      );
      expect(cli).toEqual(electron);
    },
  );

  it('delete with a history participant reporting history refuses BOT_RETENTION_UNAVAILABLE and changes no memory on both hosts', async () => {
    const results: Array<Record<string, unknown>> = [];
    for (const compose of [composeElectronPath, composeCliPath]) {
      restoreShared();
      const c = await compose(shared);
      try {
        c.register(BOTS_TOKENS.RETENTION_PARTICIPANT, {
          useValue: {
            inspect: () => ({
              memory: 0,
              history: 3,
              activeWork: false,
              supported: true,
            }),
          } satisfies BotRetentionParticipant,
        });
        const cell = await prepareCell(c);
        const before = rowsOfA(c, cell.chunkRowids);
        const code = await codeOf(() =>
          application(c).delete({
            id: BOT_A,
            expectedRevision: 1,
            retention: { memory: 'purge', history: 'purge' },
          }),
        );
        results.push({
          code,
          unchanged:
            JSON.stringify(rowsOfA(c, cell.chunkRowids)) ===
            JSON.stringify(before),
          before: counts(before),
          live: isLive(c, BOT_A),
          recall: (await cell.access.search(cell.accessA, 'zebra')).hits.length,
        });
      } finally {
        await teardown(c);
      }
    }
    expect(results[0]).toMatchObject({
      code: 'BOT_RETENTION_UNAVAILABLE',
      unchanged: true,
      before: { memories: 1, queue: 1 },
      live: true,
      recall: 1,
    });
    expect(results[1]).toEqual(results[0]);
  });

  it('rolls back the purge and the tombstone when a hook throws after the memory purge, on both hosts', async () => {
    const real = MemoryBotRetentionParticipant.prototype.applyInTransaction;
    const purged: number[] = [];
    const spy = jest
      .spyOn(MemoryBotRetentionParticipant.prototype, 'applyInTransaction')
      .mockImplementation(function (
        this: MemoryBotRetentionParticipant,
        botId,
        retention,
      ) {
        purged.push(real.call(this, botId, retention).memoryRemoved ?? 0);
        throw new Error('injected failure after the memory purge');
      });
    const results: Array<Record<string, unknown>> = [];
    try {
      for (const compose of [composeElectronPath, composeCliPath]) {
        restoreShared();
        const c = await compose(shared);
        try {
          const cell = await prepareCell(c);
          const before = rowsOfA(c, cell.chunkRowids);
          const othersBefore = othersSnapshot(c, cell.chunkRowids);
          const code = await codeOf(() =>
            application(c).delete({
              id: BOT_A,
              expectedRevision: 1,
              retention: { memory: 'purge', history: 'purge' },
            }),
          );
          results.push({
            code,
            unchanged:
              JSON.stringify(rowsOfA(c, cell.chunkRowids)) ===
              JSON.stringify(before),
            othersUnchanged:
              JSON.stringify(othersSnapshot(c, cell.chunkRowids)) ===
              JSON.stringify(othersBefore),
            before: counts(before),
            live: isLive(c, BOT_A),
            recall: (await cell.access.search(cell.accessA, 'zebra')).hits
              .length,
          });
        } finally {
          await teardown(c);
        }
      }
    } finally {
      spy.mockRestore();
    }
    // The purge statement ran (and removed A's row) before the hook threw.
    expect(purged).toEqual([1, 1]);
    expect(results[0]).toMatchObject({
      code: 'BOT_RETENTION_UNAVAILABLE',
      unchanged: true,
      othersUnchanged: true,
      before: { memories: 1, queue: 1 },
      live: true,
      recall: 1,
    });
    expect(results[1]).toEqual(results[0]);
  });

  it('archive keeps A’s rows; restore makes A recallable again, on both hosts', async () => {
    const results: Array<Record<string, unknown>> = [];
    for (const compose of [composeElectronPath, composeCliPath]) {
      restoreShared();
      const c = await compose(shared);
      try {
        const cell = await prepareCell(c);
        const before = rowsOfA(c, cell.chunkRowids);
        const archived = await application(c).archive({
          id: BOT_A,
          expectedRevision: 1,
        });
        const afterArchive = rowsOfA(c, cell.chunkRowids);
        const restored = await application(c).restore({
          id: BOT_A,
          expectedRevision: archived.record.revision,
        });
        const accessA = c
          .resolve<IBotMemoryAdmission>(
            MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
          )
          .admit({ botId: BOT_A, runRoot: w1, requested: { root: w1 } });
        const recall = await cell.access.search(accessA, 'zebra');
        results.push(
          normalise({
            archivedAt: archived.record.archivedAt === null ? null : 'set',
            restoredAt: restored.record.archivedAt,
            keptOnArchive:
              JSON.stringify(afterArchive) === JSON.stringify(before),
            afterRestore: counts(rowsOfA(c, cell.chunkRowids)),
            recall: recall.hits.map((h) => h.subject),
          }),
        );
      } finally {
        await teardown(c);
      }
    }
    expect(results[0]).toEqual({
      archivedAt: 'set',
      restoredAt: null,
      keptOnArchive: true,
      afterRestore: expect.objectContaining({ memories: 1, queue: 1 }),
      recall: [FACT_SUBJECT],
    });
    expect(results[1]).toEqual(results[0]);
  });
});
