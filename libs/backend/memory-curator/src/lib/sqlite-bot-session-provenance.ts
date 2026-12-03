/**
 * Durable bot provenance of sessions (bots phase 2a, B5a).
 *
 * Backs `IBotSessionAssociation` with the 0088 `bot_session_provenance` table
 * on the memory store's connection, so a re-key inside a store transaction
 * rolls back with the queue rows it moves.
 *
 * - A conflicting registration refuses the row durably: the refusal commits
 *   first and the error is thrown after the transaction.
 * - A child whose parent is unknown, refused, or at another root is stored as
 *   refused and `DELEGATE_ADMISSION_REFUSED` is thrown after the commit.
 * - Aliases are one hop: a re-key points the old id (and every alias of it)
 *   at the terminal row of the new id.
 * - A re-key of an active session requires its bot to be live.
 * - Every write entry point runs `assertAvailable()` first, so the bindings a
 *   partial registrar leaves behind refuse with `MEMORY_UNAVAILABLE` instead
 *   of writing provenance (TASK_2026_2391 review fix 3).
 */

import { inject, injectable } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  type BotSessionProvenance,
  type BotSessionRole,
  type IBotSessionAssociation,
  type MemoryOwnershipErrorCode,
} from '@ptah-extension/memory-contracts';
import type { MemoryOwnerLiveness } from './memory-owner-liveness';
import type {
  CuratorLogger,
  SqliteDbProvider,
} from './sqlite-reader-deps.types';

type ProvenanceState = 'active' | 'aliased' | 'refused';

/** The liveness read and the availability gate the association runs. */
export type ProvenanceLiveness = Pick<
  MemoryOwnerLiveness,
  'isLive' | 'assertAvailable'
>;

interface ProvenanceRow {
  session_id: string;
  role: BotSessionRole;
  state: ProvenanceState;
  bot_id: string | null;
  workspace_root: string | null;
  parent_session_id: string | null;
  alias_of: string | null;
  refusal_reason: string | null;
}

interface InsertRow {
  readonly sessionId: string;
  readonly role: BotSessionRole;
  readonly state: ProvenanceState;
  readonly botId: string | null;
  readonly workspaceRoot: string | null;
  readonly parentSessionId: string | null;
  readonly refusalReason: string | null;
}

/** A refusal decided inside a transaction and thrown after it commits. */
interface DeferredRefusal {
  readonly code: MemoryOwnershipErrorCode;
  readonly message: string;
}

const DEFAULT_REFUSAL_REASON = 'unresolved';

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === '';
}

function sameRoot(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return normalizeWorkspaceRoot(a) === normalizeWorkspaceRoot(b);
}

function toProvenance(
  row: ProvenanceRow,
  viaAlias: string | null,
  reasonOverride?: string,
): BotSessionProvenance {
  if (
    reasonOverride === undefined &&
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
      viaAlias,
    };
  }
  return {
    state: 'refused',
    sessionId: row.session_id,
    role: row.role,
    botId: row.bot_id,
    workspaceRoot: row.workspace_root,
    parentSessionId: row.parent_session_id,
    refusalReason:
      reasonOverride ?? row.refusal_reason ?? DEFAULT_REFUSAL_REASON,
    viaAlias,
  };
}

@injectable()
export class SqliteBotSessionProvenance implements IBotSessionAssociation {
  constructor(
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: Pick<SqliteDbProvider, 'db'>,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS)
    private readonly liveness: ProvenanceLiveness,
    @inject(TOKENS.LOGGER)
    private readonly logger: CuratorLogger,
  ) {}

  /**
   * No row: `null`. An alias returns its target with `viaAlias` set; a missing
   * target (`alias-target-missing`) or a second hop (`alias-chain`) is refused.
   */
  get(sessionId: string): BotSessionProvenance | null {
    const row = this.row(sessionId);
    if (!row) return null;
    if (row.alias_of === null) return toProvenance(row, null);
    const target = this.row(row.alias_of);
    if (!target) return toProvenance(row, null, 'alias-target-missing');
    if (target.alias_of !== null) {
      return toProvenance(target, sessionId, 'alias-chain');
    }
    return toProvenance(target, sessionId);
  }

  registerRoot(input: {
    readonly sessionId: string;
    readonly botId: string;
    readonly workspaceRoot: string;
  }): void {
    this.liveness.assertAvailable();
    if (isBlank(input.sessionId)) {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'A root session registration requires a session id',
      );
    }
    if (isBlank(input.botId)) {
      throw new MemoryOwnershipError(
        'OWNER_CONTEXT_MISSING',
        'A root session registration requires a bot id',
      );
    }
    if (isBlank(input.workspaceRoot)) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'A root session registration requires a workspace root',
      );
    }
    const refusal = this.db.transaction((): DeferredRefusal | null => {
      const existing = this.row(input.sessionId);
      if (!existing) {
        this.insert({
          sessionId: input.sessionId,
          role: 'root',
          state: 'active',
          botId: input.botId,
          workspaceRoot: input.workspaceRoot,
          parentSessionId: null,
          refusalReason: null,
        });
        return null;
      }
      const terminal = this.terminalRow(existing);
      if (!terminal) {
        return {
          code: 'PROVENANCE_UNRESOLVED',
          message: 'The session is an alias of a missing or aliased session',
        };
      }
      if (
        terminal.state === 'active' &&
        terminal.role === 'root' &&
        terminal.bot_id === input.botId &&
        sameRoot(terminal.workspace_root, input.workspaceRoot)
      ) {
        return null;
      }
      if (terminal.state === 'refused') {
        return {
          code: 'PROVENANCE_UNRESOLVED',
          message: 'The session provenance is refused',
        };
      }
      this.refuse(terminal.session_id, 'conflicting-registration');
      return {
        code: 'PROVENANCE_UNRESOLVED',
        message: 'Conflicting root session registration',
      };
    })();
    this.throwRefusal(refusal, input.sessionId);
  }

  registerChild(input: {
    readonly sessionId: string;
    readonly parentSessionId: string;
    readonly workspaceRoot: string;
  }): void {
    this.liveness.assertAvailable();
    if (isBlank(input.sessionId)) {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'A child session registration requires a session id',
      );
    }
    if (isBlank(input.parentSessionId)) {
      throw new MemoryOwnershipError(
        'DELEGATE_ADMISSION_REFUSED',
        'A child session registration requires a parent session id',
      );
    }
    if (isBlank(input.workspaceRoot)) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'A child session registration requires a workspace root',
      );
    }
    const refusal = this.db.transaction((): DeferredRefusal | null => {
      const parent = this.get(input.parentSessionId);
      const existing = this.row(input.sessionId);
      if (existing) return this.reconcileChild(existing, input, parent);

      if (!parent || parent.state !== 'active') {
        this.insert({
          sessionId: input.sessionId,
          role: 'child',
          state: 'refused',
          botId: null,
          workspaceRoot: input.workspaceRoot,
          parentSessionId: input.parentSessionId,
          refusalReason: 'parent-unknown',
        });
        return {
          code: 'DELEGATE_ADMISSION_REFUSED',
          message: 'The parent session has no active bot provenance',
        };
      }
      if (!sameRoot(parent.workspaceRoot, input.workspaceRoot)) {
        this.insert({
          sessionId: input.sessionId,
          role: 'child',
          state: 'refused',
          botId: parent.botId,
          workspaceRoot: input.workspaceRoot,
          parentSessionId: input.parentSessionId,
          refusalReason: 'parent-root-mismatch',
        });
        return {
          code: 'DELEGATE_ADMISSION_REFUSED',
          message: 'The child session root differs from its parent root',
        };
      }
      this.insert({
        sessionId: input.sessionId,
        role: 'child',
        state: 'active',
        botId: parent.botId,
        workspaceRoot: input.workspaceRoot,
        parentSessionId: parent.sessionId,
        refusalReason: null,
      });
      return null;
    })();
    this.throwRefusal(refusal, input.sessionId);
  }

  /**
   * No row: stores a refused row. An active or aliased session: refuses its
   * terminal row. An already refused session: no-op. This revokes an existing
   * association; a caller that must not revoke one uses {@link refuseIfAbsent}.
   */
  markUnresolved(input: {
    readonly sessionId: string;
    readonly role: BotSessionRole;
    readonly reason: string;
  }): void {
    this.liveness.assertAvailable();
    if (isBlank(input.sessionId)) {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'An unresolved session mark requires a session id',
      );
    }
    const reason = isBlank(input.reason)
      ? DEFAULT_REFUSAL_REASON
      : input.reason;
    this.db.transaction(() => {
      const existing = this.row(input.sessionId);
      if (!existing) {
        this.insert({
          sessionId: input.sessionId,
          role: input.role,
          state: 'refused',
          botId: null,
          workspaceRoot: null,
          parentSessionId: null,
          refusalReason: reason,
        });
        return;
      }
      const terminal = this.terminalRow(existing) ?? existing;
      if (terminal.state === 'refused') return;
      this.refuse(terminal.session_id, reason);
    })();
    this.logger.warn('[bot-provenance] session marked unresolved', {
      sessionId: input.sessionId,
      role: input.role,
      reason,
    });
  }

  /**
   * Stores `sessionId` as refused only when it has no row, in one
   * `INSERT ... ON CONFLICT DO NOTHING` statement, so an association another
   * connection committed in the meantime is never revoked. Returns whether
   * the refused row was inserted. A blank reason stores `unresolved`.
   */
  refuseIfAbsent(
    sessionId: string,
    reason: string,
    role: BotSessionRole = 'root',
  ): boolean {
    this.liveness.assertAvailable();
    if (isBlank(sessionId)) {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'A session refusal requires a session id',
      );
    }
    const refusalReason = isBlank(reason) ? DEFAULT_REFUSAL_REASON : reason;
    const now = Date.now();
    const inserted =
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
          .run(sessionId, role, refusalReason, now, now).changes,
      ) > 0;
    if (inserted) {
      this.logger.warn('[bot-provenance] absent session stored as refused', {
        sessionId,
        role,
        reason: refusalReason,
      });
    }
    return inserted;
  }

  rekey(fromSessionId: string, toSessionId: string): void {
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      this.rekeyInTransaction(fromSessionId, toSessionId);
      db.exec('COMMIT');
    } catch (error) {
      // The original failure is what the caller must see; a failed rollback
      // is logged so it is not lost, then the original error is rethrown.
      try {
        if (db.inTransaction) db.exec('ROLLBACK');
      } catch (rollbackError) {
        this.logger.error(
          '[bot-provenance] rollback after a failed re-key failed',
          rollbackError instanceof Error
            ? rollbackError
            : new Error(String(rollbackError)),
        );
      }
      throw error;
    }
  }

  /**
   * Blank, equal or unknown `from`: no-op. `from` already aliased to the
   * terminal of `to`: no-op. Otherwise the terminal of `to` (created as a copy
   * of `from` when missing) must match `from`, `from`'s bot must be live when
   * `from` is active, and `from` plus its aliases point at that terminal.
   */
  rekeyInTransaction(fromSessionId: string, toSessionId: string): void {
    if (isBlank(fromSessionId) || isBlank(toSessionId)) return;
    if (fromSessionId === toSessionId) return;
    const from = this.row(fromSessionId);
    if (!from) return;
    // Gated only once `from` has provenance, so an ordinary session's re-key
    // keeps working on a host whose ownership registration is incomplete.
    this.liveness.assertAvailable();

    const toRow = this.row(toSessionId);
    let target: ProvenanceRow | null = null;
    if (toRow) {
      target = this.terminalRow(toRow);
      if (!target) {
        throw new MemoryOwnershipError(
          'PROVENANCE_UNRESOLVED',
          'The re-key target is an alias of a missing or aliased session',
        );
      }
    }

    if (from.alias_of !== null) {
      if (target && from.alias_of === target.session_id) return;
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'The re-key source is already an alias of another session',
      );
    }
    if (target && target.session_id === from.session_id) {
      throw new MemoryOwnershipError(
        'PROVENANCE_UNRESOLVED',
        'The re-key would create an alias cycle',
      );
    }
    if (
      from.state === 'active' &&
      from.bot_id !== null &&
      !this.liveness.isLive(from.bot_id)
    ) {
      throw new MemoryOwnershipError(
        'OWNER_NOT_LIVE',
        'The bot of the re-keyed session is not live',
      );
    }

    if (target) {
      if (
        target.state !== from.state ||
        target.role !== from.role ||
        target.bot_id !== from.bot_id ||
        !sameRoot(target.workspace_root, from.workspace_root) ||
        target.parent_session_id !== from.parent_session_id
      ) {
        throw new MemoryOwnershipError(
          'PROVENANCE_UNRESOLVED',
          'The re-key target has a different provenance',
        );
      }
    } else {
      this.insert({
        sessionId: toSessionId,
        role: from.role,
        state: from.state,
        botId: from.bot_id,
        workspaceRoot: from.workspace_root,
        parentSessionId: from.parent_session_id,
        refusalReason: from.refusal_reason,
      });
    }
    const targetId = target ? target.session_id : toSessionId;
    const now = Date.now();
    // A refused child with no parent cannot be `aliased` under the 0088 CHECK;
    // it stays refused with `alias_of` set, which `get` follows all the same.
    const aliasState: ProvenanceState =
      from.role === 'child' && from.parent_session_id === null
        ? 'refused'
        : 'aliased';
    this.db
      .prepare(
        `UPDATE bot_session_provenance
            SET state = ?, alias_of = ?, updated_at = ?
          WHERE session_id = ?`,
      )
      .run(aliasState, targetId, now, fromSessionId);
    this.db
      .prepare(
        `UPDATE bot_session_provenance
            SET alias_of = ?, updated_at = ?
          WHERE alias_of = ?`,
      )
      .run(targetId, now, fromSessionId);
  }

  private get db() {
    return this.connection.db;
  }

  /** An existing child row against a repeated registration. */
  private reconcileChild(
    existing: ProvenanceRow,
    input: { readonly parentSessionId: string; readonly workspaceRoot: string },
    parent: BotSessionProvenance | null,
  ): DeferredRefusal | null {
    const terminal = this.terminalRow(existing);
    if (!terminal) {
      return {
        code: 'PROVENANCE_UNRESOLVED',
        message: 'The session is an alias of a missing or aliased session',
      };
    }
    if (terminal.state === 'refused') {
      return terminal.role === 'child'
        ? {
            code: 'DELEGATE_ADMISSION_REFUSED',
            message: 'The child session provenance is refused',
          }
        : {
            code: 'PROVENANCE_UNRESOLVED',
            message: 'The session provenance is refused',
          };
    }
    // The stored parent may since have been re-keyed: compare the session it
    // resolves to now, as `parent` was resolved through `get` as well.
    const storedParent =
      terminal.parent_session_id === null
        ? null
        : this.get(terminal.parent_session_id);
    if (
      parent !== null &&
      parent.state === 'active' &&
      terminal.state === 'active' &&
      terminal.role === 'child' &&
      terminal.bot_id === parent.botId &&
      storedParent !== null &&
      storedParent.sessionId === parent.sessionId &&
      sameRoot(terminal.workspace_root, input.workspaceRoot)
    ) {
      return null;
    }
    this.refuse(terminal.session_id, 'conflicting-registration');
    return {
      code: 'PROVENANCE_UNRESOLVED',
      message: 'Conflicting child session registration',
    };
  }

  /** Throws a committed refusal, after logging it. */
  private throwRefusal(
    refusal: DeferredRefusal | null,
    sessionId: string,
  ): void {
    if (refusal === null) return;
    this.logger.warn('[bot-provenance] session registration refused', {
      sessionId,
      code: refusal.code,
    });
    throw new MemoryOwnershipError(refusal.code, refusal.message);
  }

  /** The row itself, or its one-hop alias target; `null` for a broken alias. */
  private terminalRow(row: ProvenanceRow): ProvenanceRow | null {
    if (row.alias_of === null) return row;
    const target = this.row(row.alias_of);
    if (!target || target.alias_of !== null) return null;
    return target;
  }

  private row(sessionId: string): ProvenanceRow | undefined {
    return this.db
      .prepare('SELECT * FROM bot_session_provenance WHERE session_id = ?')
      .get(sessionId) as ProvenanceRow | undefined;
  }

  private refuse(sessionId: string, reason: string): void {
    this.db
      .prepare(
        `UPDATE bot_session_provenance
            SET state = 'refused', refusal_reason = ?, updated_at = ?
          WHERE session_id = ?`,
      )
      .run(reason, Date.now(), sessionId);
  }

  private insert(row: InsertRow): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO bot_session_provenance
           (session_id, role, state, bot_id, workspace_root, parent_session_id,
            alias_of, refusal_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        row.sessionId,
        row.role,
        row.state,
        row.botId,
        row.workspaceRoot,
        row.parentSessionId,
        row.refusalReason,
        now,
        now,
      );
  }
}
