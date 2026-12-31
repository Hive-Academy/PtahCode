import { z } from 'zod';
import {
  BotDraftOperationSchema,
  BotDraftStatusSchema,
  BotDraftSurfaceSchema,
} from '@ptah-extension/shared';
import type { SqliteDatabase } from '../sqlite-connection.service';

export type BotDraftSurface = z.infer<typeof BotDraftSurfaceSchema>;
export type BotDraftOperation = z.infer<typeof BotDraftOperationSchema>;
export type BotDraftStatus = z.infer<typeof BotDraftStatusSchema>;
export type BotDraftRowStatus = BotDraftStatus | 'accepting';
export type BotDraftSessionKind = 'top-level' | 'child';

/** Persisted row shape matching `BotDraftRow` from the bot drafts domain port. */
export interface BotDraftRow {
  draftId: string;
  sessionId: string;
  rootSessionId: string;
  sessionKind: BotDraftSessionKind;
  sessionTitle: string | null;
  workspaceRoot: string | null;
  surface: BotDraftSurface;
  operation: BotDraftOperation;
  targetBotId: string | null;
  baseRevision: number | null;
  status: BotDraftRowStatus;
  draftRevision: number;
  clientKey: string | null;
  normalizedName: string;
  proposedJson: string;
  proposedHash: string;
  rationale: string | null;
  hintsJson: string;
  suggestedJson: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  absoluteExpiresAt: number;
  supersededBy: string | null;
  acceptClaim: string | null;
  acceptClaimedAt: number | null;
  resultJson: string | null;
  editedByUser: boolean;
  finalName: string | null;
}

const safeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const BotDraftRowStatusSchema = z.union([
  BotDraftStatusSchema,
  z.literal('accepting'),
]);

const dbRowSchema = z.object({
  draft_id: z.string(),
  session_id: z.string(),
  root_session_id: z.string(),
  session_kind: z.enum(['top-level', 'child']),
  session_title: z.string().nullable(),
  workspace_root: z.string().nullable(),
  surface: BotDraftSurfaceSchema,
  operation: BotDraftOperationSchema,
  target_bot_id: z.string().nullable(),
  base_revision: z.number().int().nullable(),
  status: BotDraftRowStatusSchema,
  draft_revision: z.number().int().positive(),
  client_key: z.string().nullable(),
  normalized_name: z.string(),
  proposed_json: z.string(),
  proposed_hash: z.string(),
  rationale: z.string().nullable(),
  hints_json: z.string(),
  suggested_json: z.string(),
  created_at: safeInteger,
  updated_at: safeInteger,
  expires_at: safeInteger,
  absolute_expires_at: safeInteger,
  superseded_by: z.string().nullable(),
  accept_claim: z.string().nullable(),
  accept_claimed_at: safeInteger.nullable(),
  result_json: z.string().nullable(),
  edited_by_user: z.union([z.literal(0), z.literal(1)]),
  final_name: z.string().nullable(),
});

const SELECT_COLUMNS = `
  draft_id,
  session_id,
  root_session_id,
  session_kind,
  session_title,
  workspace_root,
  surface,
  operation,
  target_bot_id,
  base_revision,
  status,
  draft_revision,
  client_key,
  normalized_name,
  proposed_json,
  proposed_hash,
  rationale,
  hints_json,
  suggested_json,
  created_at,
  updated_at,
  expires_at,
  absolute_expires_at,
  superseded_by,
  accept_claim,
  accept_claimed_at,
  result_json,
  edited_by_user,
  final_name
`;

function toBotDraftRow(raw: unknown): BotDraftRow {
  const row = dbRowSchema.parse(raw);
  return {
    draftId: row.draft_id,
    sessionId: row.session_id,
    rootSessionId: row.root_session_id,
    sessionKind: row.session_kind,
    sessionTitle: row.session_title,
    workspaceRoot: row.workspace_root,
    surface: row.surface,
    operation: row.operation,
    targetBotId: row.target_bot_id,
    baseRevision: row.base_revision,
    status: row.status,
    draftRevision: row.draft_revision,
    clientKey: row.client_key,
    normalizedName: row.normalized_name,
    proposedJson: row.proposed_json,
    proposedHash: row.proposed_hash,
    rationale: row.rationale,
    hintsJson: row.hints_json,
    suggestedJson: row.suggested_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
    supersededBy: row.superseded_by,
    acceptClaim: row.accept_claim,
    acceptClaimedAt: row.accept_claimed_at,
    resultJson: row.result_json,
    editedByUser: row.edited_by_user === 1,
    finalName: row.final_name,
  };
}

/**
 * SQLite-backed persistence for agent-proposed bot drafts (`bot_drafts` table).
 * Implements `BotDraftRepositoryPort` structurally without importing from `libs/backend/bots`.
 */
export class SqliteBotDraftRepository {
  constructor(private readonly connection: { readonly db: SqliteDatabase }) {}

  private get db(): SqliteDatabase {
    return this.connection.db;
  }

  insert(row: BotDraftRow): void {
    this.db
      .prepare(
        `INSERT INTO bot_drafts (
          draft_id,
          session_id,
          root_session_id,
          session_kind,
          session_title,
          workspace_root,
          surface,
          operation,
          target_bot_id,
          base_revision,
          status,
          draft_revision,
          client_key,
          normalized_name,
          proposed_json,
          proposed_hash,
          rationale,
          hints_json,
          suggested_json,
          created_at,
          updated_at,
          expires_at,
          absolute_expires_at,
          superseded_by,
          accept_claim,
          accept_claimed_at,
          result_json,
          edited_by_user,
          final_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.draftId,
        row.sessionId,
        row.rootSessionId,
        row.sessionKind,
        row.sessionTitle,
        row.workspaceRoot,
        row.surface,
        row.operation,
        row.targetBotId,
        row.baseRevision,
        row.status,
        row.draftRevision,
        row.clientKey,
        row.normalizedName,
        row.proposedJson,
        row.proposedHash,
        row.rationale,
        row.hintsJson,
        row.suggestedJson,
        row.createdAt,
        row.updatedAt,
        row.expiresAt,
        row.absoluteExpiresAt,
        row.supersededBy,
        row.acceptClaim,
        row.acceptClaimedAt,
        row.resultJson,
        row.editedByUser ? 1 : 0,
        row.finalName,
      );
  }

  get(draftId: string): BotDraftRow | null {
    const raw = this.db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM bot_drafts WHERE draft_id = ?`)
      .get(draftId);
    return raw ? toBotDraftRow(raw) : null;
  }

  findByClientKey(sessionId: string, clientKey: string): BotDraftRow | null {
    const raw = this.db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM bot_drafts
         WHERE session_id = ? AND client_key = ?`,
      )
      .get(sessionId, clientKey);
    return raw ? toBotDraftRow(raw) : null;
  }

  findPendingCreateByName(
    sessionId: string,
    normalizedName: string,
  ): BotDraftRow[] {
    const rows = this.db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM bot_drafts
         WHERE session_id = ?
           AND status = 'pending-review'
           AND operation = 'create'
           AND normalized_name = ?
         ORDER BY created_at ASC, draft_id ASC`,
      )
      .all(sessionId, normalizedName);
    return rows.map(toBotDraftRow);
  }

  countPending(filter: { rootSessionId?: string }): number {
    const row =
      filter.rootSessionId !== undefined
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS count
               FROM bot_drafts
               WHERE root_session_id = ?
                 AND status IN ('pending-review', 'accepting')`,
            )
            .get(filter.rootSessionId)
        : this.db
            .prepare(
              `SELECT COUNT(*) AS count
               FROM bot_drafts
               WHERE status IN ('pending-review', 'accepting')`,
            )
            .get();
    return Number((row as { count: unknown }).count);
  }

  replaceRevision(
    draftId: string,
    expectedRevision: number,
    patch: Pick<
      BotDraftRow,
      | 'draftRevision'
      | 'normalizedName'
      | 'proposedJson'
      | 'proposedHash'
      | 'rationale'
      | 'hintsJson'
      | 'suggestedJson'
      | 'updatedAt'
      | 'expiresAt'
    >,
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE bot_drafts
         SET draft_revision = ?,
             normalized_name = ?,
             proposed_json = ?,
             proposed_hash = ?,
             rationale = ?,
             hints_json = ?,
             suggested_json = ?,
             updated_at = ?,
             expires_at = ?
         WHERE draft_id = ?
           AND status = 'pending-review'
           AND draft_revision = ?`,
      )
      .run(
        patch.draftRevision,
        patch.normalizedName,
        patch.proposedJson,
        patch.proposedHash,
        patch.rationale,
        patch.hintsJson,
        patch.suggestedJson,
        patch.updatedAt,
        patch.expiresAt,
        draftId,
        expectedRevision,
      );
    return result.changes === 1;
  }

  setStatus(
    draftId: string,
    from: readonly BotDraftRowStatus[],
    to: BotDraftRowStatus,
    patch?: Partial<
      Pick<
        BotDraftRow,
        | 'supersededBy'
        | 'updatedAt'
        | 'expiresAt'
        | 'draftRevision'
        | 'proposedHash'
      >
    >,
    expectedRevision?: number,
  ): boolean {
    if (from.length === 0) return false;
    const placeholders = from.map(() => '?').join(', ');
    const hasSupersededBy = patch?.supersededBy !== undefined ? 1 : 0;
    const hasUpdatedAt = patch?.updatedAt !== undefined ? 1 : 0;
    const hasExpiresAt = patch?.expiresAt !== undefined ? 1 : 0;
    const hasDraftRevision = patch?.draftRevision !== undefined ? 1 : 0;
    const hasProposedHash = patch?.proposedHash !== undefined ? 1 : 0;

    const result = this.db
      .prepare(
        `UPDATE bot_drafts
         SET status = ?,
             superseded_by = CASE WHEN ? = 1 THEN ? ELSE superseded_by END,
             updated_at = CASE WHEN ? = 1 THEN ? ELSE updated_at END,
             expires_at = CASE WHEN ? = 1 THEN ? ELSE expires_at END,
             draft_revision = CASE WHEN ? = 1 THEN ? ELSE draft_revision END,
             proposed_hash = CASE WHEN ? = 1 THEN ? ELSE proposed_hash END
         WHERE draft_id = ?
           AND (? IS NULL OR draft_revision = ?)
           AND status IN (${placeholders})`,
      )
      .run(
        to,
        hasSupersededBy,
        patch?.supersededBy ?? null,
        hasUpdatedAt,
        patch?.updatedAt ?? null,
        hasExpiresAt,
        patch?.expiresAt ?? null,
        hasDraftRevision,
        patch?.draftRevision ?? null,
        hasProposedHash,
        patch?.proposedHash ?? null,
        draftId,
        expectedRevision ?? null,
        expectedRevision ?? null,
        ...from,
      );
    return result.changes === 1;
  }

  claimAccept(
    draftId: string,
    draftRevision: number,
    proposedHash: string,
    claim: string,
    now: number,
    accepted?: { editedByUser: boolean; finalName: string },
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE bot_drafts
         SET status = 'accepting',
             accept_claim = ?,
             accept_claimed_at = ?,
             edited_by_user = ?,
             final_name = ?
         WHERE draft_id = ?
           AND status = 'pending-review'
           AND draft_revision = ?
           AND proposed_hash = ?`,
      )
      .run(
        claim,
        now,
        accepted?.editedByUser ? 1 : 0,
        accepted?.finalName ?? null,
        draftId,
        draftRevision,
        proposedHash,
      );
    return result.changes === 1;
  }

  completeAccept(
    draftId: string,
    claim: string,
    status: 'created' | 'updated',
    resultJson: string,
    editedByUser: boolean,
    finalName: string,
    now: number,
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE bot_drafts
         SET status = ?,
             result_json = ?,
             edited_by_user = ?,
             final_name = ?,
             updated_at = ?,
             accept_claim = NULL,
             accept_claimed_at = NULL
         WHERE draft_id = ?
           AND status = 'accepting'
           AND accept_claim = ?`,
      )
      .run(
        status,
        resultJson,
        editedByUser ? 1 : 0,
        finalName,
        now,
        draftId,
        claim,
      );
    return result.changes === 1;
  }

  releaseAccept(draftId: string, claim: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE bot_drafts
         SET status = 'pending-review',
             edited_by_user = 0,
             final_name = NULL,
             accept_claim = NULL,
             accept_claimed_at = NULL
         WHERE draft_id = ?
           AND status = 'accepting'
           AND accept_claim = ?`,
      )
      .run(draftId, claim);
    return result.changes === 1;
  }

  listStaleAccepting(claimedBefore: number): BotDraftRow[] {
    const rows = this.db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM bot_drafts
         WHERE status = 'accepting'
           AND accept_claimed_at IS NOT NULL
           AND accept_claimed_at < ?
         ORDER BY accept_claimed_at ASC, draft_id ASC`,
      )
      .all(claimedBefore);
    return rows.map(toBotDraftRow);
  }

  expireDue(now: number): string[] {
    const rows = this.db
      .prepare(
        `UPDATE bot_drafts
         SET status = 'expired',
             updated_at = ?
         WHERE status = 'pending-review'
           AND (expires_at < ? OR absolute_expires_at < ?)
         RETURNING draft_id`,
      )
      .all(now, now, now);
    return rows.map((row) => String((row as { draft_id: unknown }).draft_id));
  }

  expireSession(sessionId: string, now: number): string[] {
    const rows = this.db
      .prepare(
        `UPDATE bot_drafts
         SET status = 'expired',
             updated_at = ?
         WHERE session_id = ?
           AND status = 'pending-review'
         RETURNING draft_id`,
      )
      .all(now, sessionId);
    return rows.map((row) => String((row as { draft_id: unknown }).draft_id));
  }
}
