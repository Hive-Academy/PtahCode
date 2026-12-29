/**
 * Release 2.1.5 upgrade gate: a database at the 2.1.4 schema (version 102)
 * moves to the bundled head (0103, 0104 and 0105) with every row kept, and a build
 * that bundles only the 2.1.4 migrations refuses the upgraded file.
 *
 * Migrations up to 0102 are byte-identical in the `electron-v2.1.4` tag, so
 * `MIGRATIONS` filtered to version <= 102 is the 2.1.4 schema. The 0104 gate
 * (`0104_knowledge_migration.populated.spec.ts`) covers the vector tables;
 * this spec covers the whole 2.1.4 -> 2.1.5 step on a file that is closed and
 * opened again between the two builds, like a real update.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SqliteMigrationRunner } from '../migration-runner';
import { createMockLogger } from '../testing/mock-logger';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { MIGRATIONS as ALL_MIGRATIONS } from './index';

const VERSION_2_1_4 = 102;
const VERSION_2_1_5 = 104;
// The 2.1.5 bundle ends at 0104; later migrations are not part of this gate.
const MIGRATIONS = ALL_MIGRATIONS.filter((m) => m.version <= VERSION_2_1_5);

let Database:
  | (new (file: string) => SqliteDatabase & {
      loadExtension?: (p: string) => void;
    })
  | undefined;
let vecExtPath: string | undefined;
let ready = false;
try {
  Database = require('better-sqlite3');
  const sqliteVec = require('sqlite-vec') as { getLoadablePath: () => string };
  vecExtPath = sqliteVec.getLoadablePath();
  const probe = new (Database as NonNullable<typeof Database>)(':memory:');
  probe.loadExtension?.(vecExtPath);
  probe.close();
  ready = true;
} catch {
  ready = false;
}

const maybe = ready ? describe : describe.skip;

const USER_TABLES = [
  'memories',
  'memory_chunks',
  'code_symbols',
  'lane_outcome_records',
] as const;

maybe('release 2.1.5 upgrade from the 2.1.4 schema', () => {
  let root: string;
  let file: string;
  const open: SqliteDatabase[] = [];

  function connect(): SqliteDatabase {
    const db = new (Database as NonNullable<typeof Database>)(file);
    db.loadExtension?.(vecExtPath as string);
    open.push(db);
    return db;
  }

  function runner(db: SqliteDatabase): SqliteMigrationRunner {
    return new SqliteMigrationRunner(db, createMockLogger(), undefined, root);
  }

  function columns(db: SqliteDatabase, table: string): string[] {
    return (
      db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    ).map((c) => c.name);
  }

  /** Every row of the table, limited to the given columns, as sorted JSON. */
  function rows(
    db: SqliteDatabase,
    table: string,
    cols: readonly string[],
  ): string[] {
    return (
      db.prepare(`SELECT ${cols.join(', ')} FROM ${table}`).all() as unknown[]
    )
      .map((row) => JSON.stringify(row))
      .sort();
  }

  function maxVersion(db: SqliteDatabase): number {
    return (
      db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as {
        v: number;
      }
    ).v;
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-215-upgrade-'));
    file = path.join(root, 'ptah.db');
  });

  afterEach(() => {
    for (const db of open.splice(0)) if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function seedVersion214(): Promise<{
    before: Record<string, string[]>;
    oldLaneColumns: string[];
    oldColumns: Record<string, string[]>;
  }> {
    const db = connect();
    const result = await runner(db).applyAll(
      MIGRATIONS.filter((m) => m.version <= VERSION_2_1_4),
      { vecExtensionLoaded: true },
    );
    expect(result.finalVersion).toBe(VERSION_2_1_4);
    expect(
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'knowledge_source'")
        .get(),
    ).toBeUndefined();
    db.exec(`
      INSERT INTO memories(id,tier,kind,subject,content,created_at,updated_at,last_used_at)
        VALUES ('m1','core','fact','subject-a','body-a',1,1,1),
               ('m2','recall','fact','subject-b','body-b',2,2,2);
      INSERT INTO memory_chunks(id,memory_id,ord,text,token_count,created_at)
        VALUES ('c1','m1',0,'needle alpha',2,1),
               ('c2','m2',0,'needle beta',2,2);
      INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,token_count,created_at,updated_at,text_hash)
        VALUES ('s1','/repo','a.ts','function','alpha','code:alpha','needle gamma',2,1,1,'hash-a');
      INSERT INTO lane_outcome_records
        (run_id, executor_kind, lane_id, agent_id, model, verdict, ended_at, created_at, updated_at)
        VALUES ('run-1','cli','lane','agent','model','delivered',10,10,10),
               ('run-2','subagent','subagent','agent','model','approved',20,20,20);
    `);
    const oldColumns: Record<string, string[]> = {};
    const before: Record<string, string[]> = {};
    for (const table of USER_TABLES) {
      oldColumns[table] = columns(db, table);
      before[table] = rows(db, table, oldColumns[table]);
      expect(before[table].length).toBeGreaterThan(0);
    }
    const oldLaneColumns = oldColumns['lane_outcome_records'];
    db.close();
    return { before, oldLaneColumns, oldColumns };
  }

  it('keeps every row and applies 0103, 0104 and 0105 when the file is opened by the new build', async () => {
    const { before, oldLaneColumns, oldColumns } = await seedVersion214();

    const db = connect();
    const result = await runner(db).applyAll(MIGRATIONS, {
      vecExtensionLoaded: true,
    });
    expect(result.appliedVersions).toEqual([103, 104, 105]);
    expect(result.finalVersion).toBe(105);
    expect(maxVersion(db)).toBe(105);

    for (const table of USER_TABLES) {
      expect(rows(db, table, oldColumns[table])).toEqual(before[table]);
    }

    // 0103 adds nullable columns only: the old rows read NULL in every new one.
    const added = columns(db, 'lane_outcome_records').filter(
      (c) => !oldLaneColumns.includes(c),
    );
    expect(added).toHaveLength(23);
    const laneRows = db
      .prepare('SELECT * FROM lane_outcome_records ORDER BY run_id')
      .all() as Record<string, unknown>[];
    expect(laneRows).toHaveLength(2);
    for (const row of laneRows) {
      for (const column of added) expect(row[column]).toBeNull();
    }

    // 0104 adds the knowledge tables and 0105 adds the bot run tables, all empty.
    for (const table of [
      'knowledge_base',
      'knowledge_source',
      'knowledge_document',
      'knowledge_index_meta',
      'bot_conversations',
      'bot_session_links',
      'bot_runs',
    ]) {
      const count = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as {
        n: number;
      };
      expect(count.n).toBe(0);
    }
  });

  it('is a no-op when the upgraded file is opened again', async () => {
    await seedVersion214();
    const first = connect();
    await runner(first).applyAll(MIGRATIONS, { vecExtensionLoaded: true });
    first.close();

    const second = connect();
    const result = await runner(second).applyAll(MIGRATIONS, {
      vecExtensionLoaded: true,
    });
    expect(result.appliedVersions).toEqual([]);
    expect(result.finalVersion).toBe(105);
  });

  it('makes a 2.1.4 build refuse the upgraded file and leaves the file unchanged', async () => {
    const { before, oldColumns } = await seedVersion214();
    const upgraded = connect();
    await runner(upgraded).applyAll(MIGRATIONS, { vecExtensionLoaded: true });
    upgraded.close();

    const old = connect();
    await expect(
      runner(old).applyAll(
        MIGRATIONS.filter((m) => m.version <= VERSION_2_1_4),
        { vecExtensionLoaded: true },
      ),
    ).rejects.toThrow(
      /Refusing to downgrade[\s\S]*restore a backup[\s\S]*Do not delete the database/,
    );

    expect(maxVersion(old)).toBe(105);
    for (const table of USER_TABLES) {
      expect(rows(old, table, oldColumns[table])).toEqual(before[table]);
    }
  });
});
