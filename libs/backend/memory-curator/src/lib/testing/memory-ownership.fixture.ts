/**
 * Test fixture for bot memory ownership (bots phase 2a, B3a).
 *
 * A real SQLite file opened through `SqliteConnectionService` and migrated
 * through the full registry (0088 included), seeded with a mixed-owner,
 * mixed-root corpus: bot A's private memory at W1 and W2, bot C's workspace
 * memory at W1 (NULL owner), and ordinary rows at W1, W2, a NULL root and the
 * `''` root. Store, queue and search specs share it.
 *
 * Tombstones are written on a SECOND connection (`node:sqlite`) to the same
 * file, so a spec proves a check on the store connection sees a delete it did
 * not make itself (plan 3.1 Liveness, second-connection specs).
 *
 * Test-only: no production module imports this file.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getLoadablePath } from 'sqlite-vec';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  MemoryOwnershipError,
  type BotSessionProvenance,
  type BotSessionRole,
  type IBotSessionAssociation,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import {
  SqliteBotRepository,
  SqliteConnectionService,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  MemoryOwnerLiveness,
  type MemoryOwnershipGate,
} from '../memory-owner-liveness';
import type { QueueScope } from '../memory-partition';

/** Bot ids are 36 characters (`bots.id` CHECK). */
export const FIXTURE_BOT_A = '00000000-0000-4000-8000-00000000000a';
export const FIXTURE_BOT_C = '00000000-0000-4000-8000-00000000000c';
export const FIXTURE_ROOT_W1 = '/fixture/w1';
export const FIXTURE_ROOT_W2 = '/fixture/w2';
/** Every seeded chunk contains this term, so one lexical query hits all partitions. */
export const FIXTURE_SHARED_TERM = 'ownershipfixture';
export const FIXTURE_QUARANTINE_REASON = 'fixture-reason';
/** Fixed clock of every seeded row. */
export const FIXTURE_NOW = 1_700_000_000_000;

export type FixtureTier = 'core' | 'recall' | 'archival';

export interface SeedMemoryInput {
  readonly id: string;
  readonly ownerBotId?: string | null;
  readonly workspaceRoot?: string | null;
  readonly tier?: FixtureTier;
  readonly kind?: string;
  readonly subject?: string | null;
  readonly content?: string;
  readonly sessionId?: string | null;
  readonly pinned?: boolean;
  readonly hits?: number;
  readonly quarantineReason?: string | null;
}

export interface SeedChunkInput {
  readonly id: string;
  readonly memoryId: string;
  readonly text: string;
  readonly ord?: number;
}

export interface SeedQueueRowInput {
  readonly sessionId: string;
  readonly workspaceRoot?: string | null;
  readonly ownerBotId?: string | null;
  readonly actingBotId?: string | null;
  readonly kind?: string;
  readonly processed?: boolean;
  readonly capturedAt?: number;
}

export type FixtureBotScope =
  | { readonly kind: 'user' }
  | { readonly kind: 'workspace'; readonly workspaceRoot: string };

/** The four memory groups of the standard corpus. */
export type CorpusGroup = 'aW1' | 'aW2' | 'cW1' | 'ordinary';

/**
 * Ids seeded by `seedOwnershipCorpus`. `cW1` rows are unowned W1 rows (bot C's
 * workspace memory is the ordinary W1 partition); `ordinary*` cover the other
 * unowned roots.
 */
export interface OwnershipCorpus {
  readonly memories: {
    readonly aW1: string;
    readonly aW1Quarantined: string;
    readonly aW2: string;
    readonly cW1: string;
    readonly cW1Quarantined: string;
    readonly ordinaryW2: string;
    readonly ordinaryNullRoot: string;
    readonly ordinaryEmptyRoot: string;
  };
  /** One chunk per memory, keyed like `memories`. */
  readonly chunks: Readonly<Record<keyof OwnershipCorpus['memories'], string>>;
  /** Every queue row shares this session, so a scope is the only separator. */
  readonly mixedSessionId: string;
  /** Two unprocessed rows per scope, in capture order. */
  readonly queue: Readonly<Record<CorpusGroup, readonly [number, number]>>;
  readonly partitions: {
    readonly aW1: MemoryPartition;
    readonly aW2: MemoryPartition;
    readonly cW1: MemoryPartition;
    readonly ordinaryAll: MemoryPartition;
  };
  readonly queueScopes: Readonly<Record<CorpusGroup, QueueScope>>;
}

export interface MemoryOwnershipFixture {
  readonly dbPath: string;
  readonly connection: SqliteConnectionService;
  /** The store connection (same handle `connection.db` returns). */
  readonly db: SqliteDatabase;
  /** Completed gate; set `registrationComplete = false` to test the F9 refusal. */
  readonly gate: MemoryOwnershipGate;
  /** Real liveness over `SqliteBotRepository` on the store connection. */
  readonly liveness: MemoryOwnerLiveness;
  readonly association: FixtureBotSessionAssociation;
  seedBot(id: string, scope?: FixtureBotScope): void;
  seedMemory(input: SeedMemoryInput): string;
  /** Sets `owned` from the parent row, as the 0088 trigger requires. */
  seedChunk(input: SeedChunkInput): string;
  /** Returns the queue row id. */
  seedQueueRow(input: SeedQueueRowInput): number;
  /** Seeds bots A and C and the standard corpus. Call once per fixture. */
  seedOwnershipCorpus(): OwnershipCorpus;
  /** A second connection on the same file, opened lazily and closed by `close`. */
  secondConnection(): DatabaseSync;
  /** Tombstones a bot on the second connection, as `BotRepository.delete` would. */
  tombstoneOnSecondConnection(botId: string, retention: 'keep' | 'purge'): void;
  /** Closes both connections and removes the temp directory. */
  close(): void;
}

export interface MemoryOwnershipFixtureOptions {
  /** The spec's logger stub. */
  readonly logger: Logger;
  readonly prefix?: string;
}

interface ProvenanceRow {
  session_id: string;
  role: BotSessionRole;
  state: 'active' | 'aliased' | 'refused';
  bot_id: string | null;
  workspace_root: string | null;
  parent_session_id: string | null;
  alias_of: string | null;
  refusal_reason: string | null;
}

/**
 * SQL-backed stand-in for the B5 association, on the store connection, so a
 * re-key that fails inside a store transaction rolls back both tables.
 * `rekeyCalls` records every `rekeyInTransaction` call.
 */
export class FixtureBotSessionAssociation implements IBotSessionAssociation {
  readonly rekeyCalls: Array<{ from: string; to: string }> = [];

  constructor(private readonly db: SqliteDatabase) {}

  registerRoot(input: {
    readonly sessionId: string;
    readonly botId: string;
    readonly workspaceRoot: string;
  }): void {
    const existing = this.row(input.sessionId);
    if (existing) {
      if (
        existing.role === 'root' &&
        existing.bot_id === input.botId &&
        existing.workspace_root === input.workspaceRoot
      ) {
        return;
      }
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'Conflicting root registration',
      );
    }
    this.insert(
      input.sessionId,
      'root',
      'active',
      input.botId,
      input.workspaceRoot,
      null,
    );
  }

  registerChild(input: {
    readonly sessionId: string;
    readonly parentSessionId: string;
    readonly workspaceRoot: string;
  }): void {
    const parent = this.get(input.parentSessionId);
    if (!parent || parent.state !== 'active') {
      this.insert(
        input.sessionId,
        'child',
        'refused',
        null,
        input.workspaceRoot,
        input.parentSessionId,
        'parent-unknown',
      );
      throw new MemoryOwnershipError(
        'DELEGATE_ADMISSION_REFUSED',
        'The parent session has no bot provenance',
      );
    }
    this.insert(
      input.sessionId,
      'child',
      'active',
      parent.botId,
      input.workspaceRoot,
      input.parentSessionId,
    );
  }

  markUnresolved(input: {
    readonly sessionId: string;
    readonly role: BotSessionRole;
    readonly reason: string;
  }): void {
    const existing = this.row(input.sessionId);
    if (!existing) {
      this.insert(
        input.sessionId,
        input.role,
        'refused',
        null,
        null,
        null,
        input.reason,
      );
      return;
    }
    // As the real association: refuse the terminal row of an alias, and leave
    // an already refused row (and its reason) unchanged.
    const terminalId =
      existing.state === 'aliased' && existing.alias_of !== null
        ? existing.alias_of
        : existing.session_id;
    this.db
      .prepare(
        `UPDATE bot_session_provenance
            SET state = 'refused', refusal_reason = ?, updated_at = ?
          WHERE session_id = ? AND state <> 'refused'`,
      )
      .run(input.reason, FIXTURE_NOW, terminalId);
  }

  /** One `INSERT ... ON CONFLICT DO NOTHING`, as the real association does. */
  refuseIfAbsent(
    sessionId: string,
    reason: string,
    role: BotSessionRole = 'root',
  ): boolean {
    return (
      Number(
        this.db
          .prepare(
            `INSERT INTO bot_session_provenance
               (session_id, role, state, bot_id, workspace_root,
                parent_session_id, alias_of, refusal_reason, created_at,
                updated_at)
             VALUES (?, ?, 'refused', NULL, NULL, NULL, NULL, ?, ?, ?)
             ON CONFLICT(session_id) DO NOTHING`,
          )
          .run(sessionId, role, reason, FIXTURE_NOW, FIXTURE_NOW).changes,
      ) > 0
    );
  }

  rekey(fromSessionId: string, toSessionId: string): void {
    this.db.transaction(() =>
      this.rekeyInTransaction(fromSessionId, toSessionId),
    )();
  }

  /**
   * No row under `from`: no-op. A `to` row of another bot: throws
   * `PROVENANCE_UNRESOLVED`. Otherwise `to` gets `from`'s provenance and
   * `from` becomes an alias of it.
   */
  rekeyInTransaction(fromSessionId: string, toSessionId: string): void {
    this.rekeyCalls.push({ from: fromSessionId, to: toSessionId });
    const from = this.row(fromSessionId);
    if (!from) return;
    const to = this.row(toSessionId);
    if (to && to.bot_id !== from.bot_id) {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'Re-key target belongs to another bot',
      );
    }
    if (!to) {
      this.insert(
        toSessionId,
        from.role,
        from.state,
        from.bot_id,
        from.workspace_root,
        from.parent_session_id,
        from.refusal_reason,
      );
    }
    this.db
      .prepare(
        "UPDATE bot_session_provenance SET state = 'aliased', alias_of = ?, updated_at = ? WHERE session_id = ?",
      )
      .run(toSessionId, FIXTURE_NOW, fromSessionId);
  }

  get(sessionId: string): BotSessionProvenance | null {
    const row = this.row(sessionId);
    if (!row) return null;
    if (row.state === 'aliased' && row.alias_of !== null) {
      const target = this.get(row.alias_of);
      return target ? { ...target, viaAlias: sessionId } : null;
    }
    if (
      row.state === 'active' &&
      row.bot_id !== null &&
      row.workspace_root !== null
    ) {
      return {
        state: 'active',
        sessionId: row.session_id,
        role: row.role,
        botId: row.bot_id,
        workspaceRoot: row.workspace_root,
        parentSessionId: row.parent_session_id,
        viaAlias: null,
      };
    }
    return {
      state: 'refused',
      sessionId: row.session_id,
      role: row.role,
      botId: row.bot_id,
      workspaceRoot: row.workspace_root,
      parentSessionId: row.parent_session_id,
      refusalReason: row.refusal_reason ?? 'unresolved',
      viaAlias: null,
    };
  }

  private row(sessionId: string): ProvenanceRow | undefined {
    return this.db
      .prepare('SELECT * FROM bot_session_provenance WHERE session_id = ?')
      .get(sessionId) as ProvenanceRow | undefined;
  }

  private insert(
    sessionId: string,
    role: BotSessionRole,
    state: ProvenanceRow['state'],
    botId: string | null,
    workspaceRoot: string | null,
    parentSessionId: string | null,
    refusalReason: string | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO bot_session_provenance
           (session_id, role, state, bot_id, workspace_root, parent_session_id,
            alias_of, refusal_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        sessionId,
        role,
        state,
        botId,
        workspaceRoot,
        parentSessionId,
        refusalReason,
        FIXTURE_NOW,
        FIXTURE_NOW,
      );
  }
}

/** Opens and migrates a temp database and returns the fixture over it. */
export async function createMemoryOwnershipFixture(
  options: MemoryOwnershipFixtureOptions,
): Promise<MemoryOwnershipFixture> {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), options.prefix ?? 'ptah-memory-ownership-'),
  );
  const dbPath = path.join(dir, 'ptah.db');
  const connection = new SqliteConnectionService(dbPath, options.logger);
  try {
    await connection.openAndMigrate();
  } catch (error: unknown) {
    // degradation-audit: reported - rethrown below; cleanup failures must not
    // replace the initialization error, so each is ignored on its own.
    try {
      connection.close();
    } catch {
      // degradation-audit: reported - the initialization error is rethrown below
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // degradation-audit: reported - the initialization error is rethrown below
    }
    throw error;
  }
  const db = connection.db;
  const gate: MemoryOwnershipGate = { registrationComplete: true };
  const liveness = new MemoryOwnerLiveness(
    new SqliteBotRepository(connection, options.logger),
    connection,
    gate,
  );
  const association = new FixtureBotSessionAssociation(db);
  let second: DatabaseSync | null = null;
  let corpusSeeded = false;

  const seedBot = (
    id: string,
    scope: FixtureBotScope = { kind: 'user' },
  ): void => {
    const root = scope.kind === 'workspace' ? scope.workspaceRoot : null;
    db.prepare(
      `INSERT INTO bots (id, schema_version, revision, definition_json, scope_kind,
         workspace_root, name, enabled, created_at, updated_at)
       VALUES (?, 1, 1, '{}', ?, ?, ?, 1, ?, ?)`,
    ).run(
      id,
      scope.kind,
      root,
      'fixture-' + id.slice(-4),
      FIXTURE_NOW,
      FIXTURE_NOW,
    );
  };

  const seedMemory = (input: SeedMemoryInput): string => {
    const quarantined = input.quarantineReason != null;
    db.prepare(
      `INSERT INTO memories (id, session_id, workspace_root, tier, kind, subject,
         content, hits, pinned, created_at, updated_at, last_used_at,
         quarantined_at, quarantine_reason, owner_bot_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id,
      input.sessionId ?? null,
      input.workspaceRoot ?? null,
      input.tier ?? 'core',
      input.kind ?? 'fact',
      input.subject ?? null,
      input.content ?? `${FIXTURE_SHARED_TERM} content of ${input.id}`,
      input.hits ?? 0,
      input.pinned ? 1 : 0,
      FIXTURE_NOW,
      FIXTURE_NOW,
      FIXTURE_NOW,
      quarantined ? FIXTURE_NOW : null,
      quarantined ? input.quarantineReason : null,
      input.ownerBotId ?? null,
    );
    return input.id;
  };

  const seedChunk = (input: SeedChunkInput): string => {
    db.prepare(
      `INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at, owned)
       VALUES (?, ?, ?, ?, 1, ?,
         (SELECT owner_bot_id IS NOT NULL FROM memories WHERE id = ?))`,
    ).run(
      input.id,
      input.memoryId,
      input.ord ?? 0,
      input.text,
      FIXTURE_NOW,
      input.memoryId,
    );
    return input.id;
  };

  let captureClock = FIXTURE_NOW;
  const seedQueueRow = (input: SeedQueueRowInput): number => {
    captureClock += 1;
    const result = db
      .prepare(
        `INSERT INTO observation_queue (session_id, workspace_root, kind, captured_at,
           processed_at, owner_bot_id, acting_bot_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId,
        input.workspaceRoot ?? null,
        input.kind ?? 'tool-use',
        input.capturedAt ?? captureClock,
        input.processed ? FIXTURE_NOW : null,
        input.ownerBotId ?? null,
        input.actingBotId ?? null,
      );
    return Number(result.lastInsertRowid);
  };

  const seedOwnershipCorpus = (): OwnershipCorpus => {
    if (corpusSeeded) throw new Error('The ownership corpus is already seeded');
    corpusSeeded = true;
    seedBot(FIXTURE_BOT_A);
    seedBot(FIXTURE_BOT_C, {
      kind: 'workspace',
      workspaceRoot: FIXTURE_ROOT_W1,
    });
    const specs: Record<
      keyof OwnershipCorpus['memories'],
      Omit<SeedMemoryInput, 'id'>
    > = {
      aW1: { ownerBotId: FIXTURE_BOT_A, workspaceRoot: FIXTURE_ROOT_W1 },
      aW1Quarantined: {
        ownerBotId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
        quarantineReason: FIXTURE_QUARANTINE_REASON,
      },
      aW2: { ownerBotId: FIXTURE_BOT_A, workspaceRoot: FIXTURE_ROOT_W2 },
      cW1: { workspaceRoot: FIXTURE_ROOT_W1 },
      cW1Quarantined: {
        workspaceRoot: FIXTURE_ROOT_W1,
        quarantineReason: FIXTURE_QUARANTINE_REASON,
      },
      ordinaryW2: { workspaceRoot: FIXTURE_ROOT_W2 },
      ordinaryNullRoot: { workspaceRoot: null },
      ordinaryEmptyRoot: { workspaceRoot: '' },
    };
    const memories = {} as Record<keyof OwnershipCorpus['memories'], string>;
    const chunks = {} as Record<keyof OwnershipCorpus['memories'], string>;
    for (const key of Object.keys(specs) as Array<keyof typeof specs>) {
      memories[key] = seedMemory({ id: `mem-${key}`, ...specs[key] });
      chunks[key] = seedChunk({
        id: `chunk-${key}`,
        memoryId: memories[key],
        text: `${FIXTURE_SHARED_TERM} ${key}`,
      });
    }

    const mixedSessionId = 'session-mixed';
    const queueScopes: Record<CorpusGroup, QueueScope> = {
      aW1: {
        kind: 'bot',
        actingBotId: FIXTURE_BOT_A,
        ownerBotId: FIXTURE_BOT_A,
        root: FIXTURE_ROOT_W1,
      },
      aW2: {
        kind: 'bot',
        actingBotId: FIXTURE_BOT_A,
        ownerBotId: FIXTURE_BOT_A,
        root: FIXTURE_ROOT_W2,
      },
      cW1: {
        kind: 'bot',
        actingBotId: FIXTURE_BOT_C,
        ownerBotId: null,
        root: FIXTURE_ROOT_W1,
      },
      ordinary: { kind: 'ordinary' },
    };
    const queueRow = (group: CorpusGroup): number => {
      const scope = queueScopes[group];
      return scope.kind === 'bot'
        ? seedQueueRow({
            sessionId: mixedSessionId,
            workspaceRoot: scope.root,
            ownerBotId: scope.ownerBotId,
            actingBotId: scope.actingBotId,
          })
        : seedQueueRow({
            sessionId: mixedSessionId,
            workspaceRoot: FIXTURE_ROOT_W1,
          });
    };
    // Interleaved, so a LIMIT applied before the scope filter would show.
    const groups: CorpusGroup[] = ['ordinary', 'aW1', 'cW1', 'aW2'];
    const first = groups.map((g) => queueRow(g));
    const second = groups.map((g) => queueRow(g));
    const queue = Object.fromEntries(
      groups.map((g, i) => [g, [first[i], second[i]] as const]),
    ) as Record<CorpusGroup, readonly [number, number]>;

    return {
      memories,
      chunks,
      mixedSessionId,
      queue,
      partitions: {
        aW1: {
          kind: 'owned',
          ownerBotId: FIXTURE_BOT_A,
          root: FIXTURE_ROOT_W1,
        },
        aW2: {
          kind: 'owned',
          ownerBotId: FIXTURE_BOT_A,
          root: FIXTURE_ROOT_W2,
        },
        cW1: { kind: 'workspace', root: FIXTURE_ROOT_W1 },
        ordinaryAll: { kind: 'unowned', root: undefined },
      },
      queueScopes,
    };
  };

  const secondConnection = (): DatabaseSync => {
    if (!second) {
      // The vec0 shadow-table triggers fire on a purge, so the second
      // connection loads sqlite-vec whenever the store connection did.
      const loadVec = connection.vecExtensionLoaded;
      second = new DatabaseSync(dbPath, { allowExtension: loadVec });
      if (loadVec) second.loadExtension(getLoadablePath());
      second.exec('PRAGMA busy_timeout = 5000');
    }
    return second;
  };

  const tombstoneOnSecondConnection = (
    botId: string,
    retention: 'keep' | 'purge',
  ): void => {
    const other = secondConnection();
    const purge = retention === 'purge' ? 1 : 0;
    other.exec('BEGIN IMMEDIATE');
    try {
      if (purge) {
        other.prepare('DELETE FROM memories WHERE owner_bot_id = ?').run(botId);
        other
          .prepare('DELETE FROM observation_queue WHERE owner_bot_id = ?')
          .run(botId);
      }
      const changed = other
        .prepare(
          `UPDATE bots SET deleted_at = ?, definition_json = NULL, name = NULL,
             enabled = 0, archived_at = NULL, retain_memory = ?, retain_history = 0
           WHERE id = ? AND deleted_at IS NULL`,
        )
        .run(FIXTURE_NOW + 1, purge ? 0 : 1, botId);
      if (Number(changed.changes) !== 1) {
        throw new Error(`No live fixture bot ${botId} to tombstone`);
      }
      other.exec('COMMIT');
    } catch (error: unknown) {
      other.exec('ROLLBACK');
      throw error;
    }
  };

  const close = (): void => {
    if (second) {
      second.close();
      second = null;
    }
    connection.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    dbPath,
    connection,
    db,
    gate,
    liveness,
    association,
    seedBot,
    seedMemory,
    seedChunk,
    seedQueueRow,
    seedOwnershipCorpus,
    secondConnection,
    tombstoneOnSecondConnection,
    close,
  };
}
