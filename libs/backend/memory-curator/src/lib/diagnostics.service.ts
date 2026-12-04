import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  PERSISTENCE_TOKENS,
  SqliteConnectionService,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import { MEMORY_TOKENS } from './di/tokens';
import { MemoryCuratorService } from './memory-curator.service';
import { MemoryRetentionService } from './retention/memory-retention.service';
import { readMemoryTriggers } from './triggers/memory-trigger-config';
import type {
  MemoryCuratorEvent,
  MemoryDbHealth,
  MemoryDiagnosticsSnapshot,
} from './diagnostics.types';

interface CountRow {
  readonly n: number;
}

const UNOWNED_MEMORIES_SQL =
  'SELECT COUNT(*) AS n FROM memories WHERE owner_bot_id IS NULL';
const UNOWNED_CHUNKS_SQL =
  'SELECT COUNT(*) AS n FROM memory_chunks mc JOIN memories m ON m.id = mc.memory_id WHERE m.owner_bot_id IS NULL';
const OWNED_CHUNKS_SQL =
  'SELECT COUNT(*) AS n FROM memory_chunks mc JOIN memories m ON m.id = mc.memory_id WHERE m.owner_bot_id IS NOT NULL';
const UNOWNED_VEC_SQL =
  'SELECT COUNT(*) AS n FROM memory_chunks_vec v JOIN memory_chunks mc ON mc.rowid = v.rowid JOIN memories m ON m.id = mc.memory_id WHERE m.owner_bot_id IS NULL';
const UNOWNED_VEC_ROWIDS_SQL =
  'SELECT COUNT(*) AS n FROM memory_chunks_vec_rowids v JOIN memory_chunks mc ON mc.rowid = v.rowid JOIN memories m ON m.id = mc.memory_id WHERE m.owner_bot_id IS NULL';

@injectable()
export class MemoryDiagnosticsService {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly sqlite: SqliteConnectionService,
    @inject(MEMORY_TOKENS.MEMORY_CURATOR)
    private readonly curator: MemoryCuratorService,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(PERSISTENCE_TOKENS.VEC_STATUS)
    private readonly vecStatus: VecStatusService,
    @inject(MEMORY_TOKENS.MEMORY_RETENTION_SERVICE)
    private readonly retention: MemoryRetentionService,
  ) {}

  async getSnapshot(
    _workspaceRoot?: string | null,
    eventLimit = 10,
  ): Promise<MemoryDiagnosticsSnapshot> {
    const lastRun = this.curator.lastRunInfo();
    const recentEvents: readonly MemoryCuratorEvent[] =
      this.curator.recentEvents(eventLimit);
    const dbHealth = this.readDbHealth();
    const triggers = readMemoryTriggers(this.workspace);

    return {
      lastRunAt: lastRun.at,
      lastRunStats: lastRun.stats,
      recentEvents,
      dbHealth,
      // Required storage relies on the MemoryRetentionService never-throws contract pinned by its degradation specs.
      storage: this.retention.storageHealth(),
      triggers,
    };
  }

  /**
   * Public counts cover the unowned partition only, so adding bot-owned rows
   * never changes them (0088). The coherence checks also compare the owned
   * chunks with `memory_chunks_owned_fts` and every chunk with the vec table;
   * those internal totals never leave this method, only `coherent` and the
   * mismatch names do.
   */
  private readDbHealth(): MemoryDbHealth {
    const vecLoaded = this.vecStatus.available;
    const db = this.sqlite.db;
    const countErrors: string[] = [];
    const count = (label: string, sql: string): number =>
      this.safeCount(db, label, [sql], countErrors);

    const memories = count('memories', UNOWNED_MEMORIES_SQL);
    const memory_chunks = count('memory_chunks', UNOWNED_CHUNKS_SQL);
    const memory_chunks_fts = count(
      'memory_chunks_fts_docsize',
      'SELECT COUNT(*) AS n FROM memory_chunks_fts_docsize',
    );
    const ownedChunks = count('memory_chunks_owned', OWNED_CHUNKS_SQL);
    const ownedFts = count(
      'memory_chunks_owned_fts_docsize',
      'SELECT COUNT(*) AS n FROM memory_chunks_owned_fts_docsize',
    );
    const code_symbols = count(
      'code_symbols',
      'SELECT COUNT(*) AS n FROM code_symbols',
    );
    const memory_chunks_vec = vecLoaded
      ? this.safeCount(
          db,
          'memory_chunks_vec',
          [UNOWNED_VEC_SQL, UNOWNED_VEC_ROWIDS_SQL],
          countErrors,
        )
      : 0;
    const allChunksVec = vecLoaded
      ? this.safeCount(
          db,
          'memory_chunks_vec',
          [
            'SELECT COUNT(*) AS n FROM memory_chunks_vec',
            'SELECT COUNT(*) AS n FROM memory_chunks_vec_rowids',
          ],
          countErrors,
        )
      : 0;
    const code_symbols_vec = vecLoaded
      ? this.safeCount(
          db,
          'code_symbols_vec',
          [
            'SELECT COUNT(*) AS n FROM code_symbols_vec',
            'SELECT COUNT(*) AS n FROM code_symbols_vec_rowids',
          ],
          countErrors,
        )
      : 0;

    const failedTables = new Set(countErrors.map((e) => e.split(':')[0]));
    const counted = (...labels: string[]): boolean =>
      labels.every((label) => !failedTables.has(label));
    const mismatches: string[] = [];
    if (
      vecLoaded &&
      counted('memory_chunks', 'memory_chunks_owned', 'memory_chunks_vec') &&
      memory_chunks + ownedChunks !== allChunksVec
    ) {
      mismatches.push('memory_chunks/memory_chunks_vec');
    }
    const unownedFtsMismatch =
      counted('memory_chunks', 'memory_chunks_fts_docsize') &&
      memory_chunks !== memory_chunks_fts;
    const ownedFtsMismatch =
      counted('memory_chunks_owned', 'memory_chunks_owned_fts_docsize') &&
      ownedChunks !== ownedFts;
    if (unownedFtsMismatch || ownedFtsMismatch) {
      mismatches.push('memory_chunks/memory_chunks_fts');
    }
    if (
      vecLoaded &&
      counted('code_symbols', 'code_symbols_vec') &&
      code_symbols !== code_symbols_vec
    ) {
      mismatches.push('code_symbols/code_symbols_vec');
    }

    return {
      memories,
      memory_chunks,
      memory_chunks_vec,
      memory_chunks_fts,
      code_symbols,
      code_symbols_vec,
      coherent: mismatches.length === 0,
      mismatches,
      countErrors: countErrors.length > 0 ? countErrors : undefined,
    };
  }

  /**
   * Runs each statement in turn until one succeeds; a vec table count falls
   * back to its rowid shadow table. Records the last failure under `label`
   * and returns 0 when every statement fails.
   */
  private safeCount(
    db: SqliteConnectionService['db'],
    label: string,
    statements: readonly string[],
    errors: string[],
  ): number {
    let message = '';
    for (const sql of statements) {
      try {
        const row = db.prepare(sql).get() as CountRow | undefined;
        return row?.n ?? 0;
      } catch (err: unknown) {
        // degradation-audit: reported - the next statement is tried; when all
        // fail the count is logged at warn and listed in countErrors.
        message = err instanceof Error ? err.message : String(err);
      }
    }
    errors.push(`${label}: ${message}`);
    this.logger.warn('[memory-curator] db-health count failed', {
      table: label,
      error: message,
    });
    return 0;
  }
}
