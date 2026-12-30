/**
 * ObservationQueueStore — typed CRUD over the `observation_queue` table.
 *
 * Captures hook-side observations (PostToolUse Read/tool results, ToolFailure,
 * Stop, UserPromptSubmit) BEFORE the cue-match/threshold gates inside
 * `MemoryTriggerService`, then drained inside `invokeCurate` to compose the
 * curator transcript. Rows are marked processed only on curator success.
 *
 * ## Writes are BATCHED (TASK_2026_323, blocker B2)
 *
 * better-sqlite3 runs entirely on the calling thread, which in Electron is the
 * SAME thread that owns every `BrowserWindow`. The capture path fires from six
 * hook sites on every tool call, every assistant turn and every prompt submit,
 * so three sessions driving CLI agents produced 100+ serialized synchronous
 * INSERTs per turn — each one re-preparing its statement, each one its own
 * implicit transaction (its own fsync under `synchronous = NORMAL`) against a
 * single connection with `busy_timeout = 5000`.
 *
 * So {@link enqueue} no longer writes. It appends to an in-memory array which
 * is drained by {@link flush} in ONE transaction, either on an `unref`'d 250 ms
 * timer or as soon as {@link FLUSH_THRESHOLD} rows are pending. The batch costs
 * one prepare (cached, see {@link ObservationQueueStore.statement}) and one
 * commit instead of N of each.
 *
 * **Every read flushes first.** `drainForSession`, `peekForSession`,
 * `countUnprocessed` and `backfillSessionId` all call {@link flush} before they
 * touch SQL. A flush writes at most one bounded transaction. Rows above that
 * cap remain pending until the next tick, so a read can return before an
 * unusually large backlog is fully durable.
 *
 * Deleting old rows is NOT this store's job: `ObservationRetentionStore`
 * (`retention/observation-retention.store.ts`) purges processed rows and
 * quarantines stuck ones in bounded, yielding batches (TASK_2026_440).
 */
import { inject, injectable } from 'tsyringe';
import {
  blankToUndefined,
  DESKTOP_REDACTED_TEXT,
  isDesktopControlToolName,
  isDesktopSecretTool,
  redactDesktopToolInput,
} from '@ptah-extension/shared';
import { RepeatedWarningLimiter, TOKENS } from '@ptah-extension/vscode-core';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  type BotSessionProvenance,
  type IBotSessionAssociation,
  type IMemoryOwnerLiveness,
} from '@ptah-extension/memory-contracts';
import type {
  CuratorLogger,
  SqliteDbProvider,
} from './sqlite-reader-deps.types';
import {
  PERSISTENCE_TOKENS,
  type SqliteDatabase,
  type SqliteStatement,
} from '@ptah-extension/persistence-sqlite';
import {
  ORDINARY_QUEUE_SCOPE,
  queueScopePredicate,
  type QueueScope,
  type SqlFragment,
} from './memory-partition';
import { observationHoldsAttachment } from './attachment-exclusion';

export type ObservationKind =
  | 'tool-use'
  | 'tool-failure'
  | 'assistant-turn'
  | 'user-prompt'
  | 'file-read'
  | 'commit';

export interface ObservationQueueInsert {
  readonly sessionId: string;
  readonly workspaceRoot: string | null;
  readonly kind: ObservationKind;
  readonly toolName?: string | null;
  readonly toolInputJson?: string | null;
  readonly toolResponseText?: string | null;
  readonly assistantMessage?: string | null;
  readonly userPrompt?: string | null;
  readonly filePath?: string | null;
  readonly promptNumber?: number | null;
}

export interface ObservationQueueRow extends ObservationQueueInsert {
  readonly id: number;
  readonly capturedAt: number;
  readonly processedAt: number | null;
}

/**
 * The projection {@link ObservationQueueStore.drainForSession} returns.
 *
 * Deliberately NOT {@link ObservationQueueRow}: the curator's only consumer of
 * a drained row is `formatObservationRow`, which reads exactly these eight
 * fields. `SELECT *` additionally materialised `session_id` (which the caller
 * supplied), `workspace_root`, `prompt_number`, `captured_at` and
 * `processed_at` — 500 copies of a string the caller already holds, for rows
 * that can each carry 16 KB of text.
 */
export interface ObservationDraftRow {
  readonly id: number;
  readonly kind: ObservationKind;
  readonly toolName: string | null;
  readonly toolInputJson: string | null;
  readonly toolResponseText: string | null;
  readonly assistantMessage: string | null;
  readonly userPrompt: string | null;
  readonly filePath: string | null;
}

/**
 * One row of {@link ObservationQueueStore.listDeferredSessions}. `workspaceRoot`
 * is always safe to dispatch by: a session whose unprocessed rows span more
 * than one distinct non-null `workspace_root`, or mix a null root with a
 * non-null one, is excluded by the query itself rather than reported here
 * (TASK_2026_2561 review) — the drain that follows a dispatch has no root
 * filter of its own, so a caller that fed it an arbitrary collapsed root
 * would curate another workspace's rows under this one's.
 */
export interface DeferredSessionSummary {
  readonly sessionId: string;
  readonly workspaceRoot: string | null;
  readonly unprocessedCount: number;
  readonly oldestCapturedAt: number;
}

/** Maximum byte length of `tool_response_text` retained at capture time. */
export const OBSERVATION_TOOL_RESPONSE_MAX_BYTES = 16 * 1024;

/**
 * Maximum byte length of `tool_input_json` retained at capture time.
 *
 * Previously uncapped, which is how a single `Write` tool call could push a
 * whole file body into the queue. `formatObservationRow` never shows more than
 * 1000 characters of it, so nothing downstream can tell the difference.
 */
export const OBSERVATION_TOOL_INPUT_MAX_BYTES = 4 * 1024;

/**
 * Maximum byte length of `assistant_message` / `user_prompt` at capture time.
 * The transcript composer truncates both far harder (2000 / 1000 characters).
 */
export const OBSERVATION_MESSAGE_MAX_BYTES = 16 * 1024;

/**
 * Byte budget for ONE {@link ObservationQueueStore.drainForSession} call,
 * measured across the `tool_response_text` of the rows it returns.
 *
 * The row limit alone bounds nothing useful: 500 rows × 16 KB is 8 MB of JS
 * strings allocated in a single tick, on the thread that also paints the UI.
 * The drain streams rows and stops once the budget is met, so a curate pass
 * costs a bounded allocation regardless of how chatty the session was.
 */
export const OBSERVATION_DRAIN_BYTE_BUDGET = 2 * 1024 * 1024;

/** How long a pending batch may sit before it is written. */
const FLUSH_INTERVAL_MS = 250;

/** Pending row count that forces an immediate flush rather than waiting. */
const FLUSH_THRESHOLD = 64;
const MAX_TRANSACTION_ROWS = 16;

/**
 * Hard ceiling on the pending buffer. Only reachable when the connection is
 * unavailable (every successful flush empties the buffer), so it exists to stop
 * an offline database from turning the capture path into a memory leak.
 */
const MAX_PENDING_ROWS = 4096;

const INSERT_SQL = `INSERT INTO observation_queue
     (session_id, workspace_root, prompt_number, kind, tool_name,
      tool_input_json, tool_response_text, assistant_message, user_prompt,
      file_path, captured_at, processed_at, owner_bot_id, acting_bot_id)
   VALUES (@session_id, @workspace_root, @prompt_number, @kind, @tool_name,
           @tool_input_json, @tool_response_text, @assistant_message, @user_prompt,
           @file_path, @captured_at, NULL, @owner_bot_id, @acting_bot_id)`;

/*
 * The queue statements below take a queue-scope predicate
 * (`queueScopePredicate`, `memory-partition.ts`). It is AND-ed into the WHERE
 * clause, so it filters BEFORE `ORDER BY`/`LIMIT`: a scope never spends its
 * row limit on another scope's rows. The predicate SQL text is fixed per scope
 * kind (only its parameters vary), so the statement cache stays bounded.
 */

function drainSql(predicate: string): string {
  return `SELECT id, kind, tool_name, tool_input_json, tool_response_text,
                 assistant_message, user_prompt, file_path
            FROM observation_queue
           WHERE session_id = ? AND processed_at IS NULL AND ${predicate}
           ORDER BY captured_at ASC, id ASC
           LIMIT ?`;
}

function peekSql(predicate: string): string {
  return `SELECT * FROM observation_queue
           WHERE session_id = ? AND ${predicate}
           ORDER BY captured_at DESC, id DESC
           LIMIT ?`;
}

function markProcessedSql(predicate: string): string {
  return `UPDATE observation_queue SET processed_at = ? WHERE id = ? AND ${predicate}`;
}

function countUnprocessedSql(predicate: string): string {
  return `SELECT COUNT(*) AS n FROM observation_queue WHERE session_id = ? AND processed_at IS NULL AND ${predicate}`;
}

/**
 * Distinct sessions carrying unprocessed rows, oldest first (TASK_2026_2561,
 * finding B): the boot-scan recovery pass's only source of sessions that have
 * no live trigger left to drain them.
 *
 * Two `HAVING` conditions run before `LIMIT`, so neither kind of excluded
 * session ever occupies one of the limited rows fetched — not merely one of
 * the smaller batch a caller later dispatches from (TASK_2026_2561 review,
 * second round):
 *
 * - `oldest >= ?`: a session whose OWN oldest unprocessed row (across every
 *   root it has any) is below the caller's bound is excluded whole, because
 *   a dispatch drains every unprocessed row of a session id regardless of
 *   which root fetched it.
 * - The two `COUNT` conditions: a session whose unprocessed rows do not all
 *   share one non-null `workspace_root` — two or more distinct non-null
 *   roots, or a mix of a null root and a non-null one — is excluded whole.
 *   `COUNT(DISTINCT workspace_root)` ignores NULL rows by itself, so a
 *   session with only null roots is still selected (same as today); the
 *   second condition is what catches a NULL/non-null mix that the first
 *   alone would miss.
 */
function deferredSessionsSql(predicate: string): string {
  return `SELECT session_id, workspace_root, COUNT(*) AS n, MIN(captured_at) AS oldest
            FROM observation_queue
           WHERE processed_at IS NULL AND ${predicate}
           GROUP BY session_id
           HAVING COUNT(DISTINCT workspace_root) <= 1
              AND (COUNT(workspace_root) = 0 OR COUNT(workspace_root) = COUNT(*))
              AND oldest >= ?
           ORDER BY oldest ASC
           LIMIT ?`;
}

/** Unscoped re-key: used only when no session association is bound, or for a refused session. */
const BACKFILL_SQL = `UPDATE observation_queue SET session_id = ? WHERE session_id = ?`;

function scopedBackfillSql(predicate: string): string {
  return `UPDATE observation_queue SET session_id = ? WHERE session_id = ? AND (${predicate})`;
}

/**
 * Unprocessed rows under a session that do NOT match `predicate`. `COALESCE`
 * because the bot predicate is NULL (not false) for a row whose actor or root
 * is NULL, and `NOT NULL` would hide exactly the ordinary rows this counts.
 */
function strayUnprocessedSql(predicate: string): string {
  return `SELECT COUNT(*) AS n FROM observation_queue
           WHERE session_id = ? AND processed_at IS NULL AND COALESCE((${predicate}), 0) = 0`;
}

/**
 * Internal capture event published when a new row reaches the table. Routine
 * capture is deliberately not bridged to a renderer: it is persistence
 * telemetry, not a curated-memory outcome.
 *
 * Published from {@link ObservationQueueStore.flush}, after the batch commits,
 * NOT from `enqueue`. Two reasons, both deliberate: the event's contract is
 * "this row is in the table", which is only true after the commit; and the one
 * listener can only observe committed rows.
 */
export interface ObservationCaptureEvent {
  readonly sessionId: string;
  readonly workspaceRoot: string | null;
  readonly kind: ObservationKind;
  readonly timestamp: number;
}

export type ObservationCaptureListener = (
  event: ObservationCaptureEvent,
) => void;

interface ObservationRow {
  id: number;
  session_id: string;
  workspace_root: string | null;
  prompt_number: number | null;
  kind: ObservationKind;
  tool_name: string | null;
  tool_input_json: string | null;
  tool_response_text: string | null;
  assistant_message: string | null;
  user_prompt: string | null;
  file_path: string | null;
  captured_at: number;
  processed_at: number | null;
}

type ObservationDraftDbRow = Pick<
  ObservationRow,
  | 'id'
  | 'kind'
  | 'tool_name'
  | 'tool_input_json'
  | 'tool_response_text'
  | 'assistant_message'
  | 'user_prompt'
  | 'file_path'
>;

/** Named bind parameters for {@link INSERT_SQL}, built once at enqueue time. */
interface ObservationBindParams extends Record<string, unknown> {
  session_id: string;
  workspace_root: string | null;
  prompt_number: number | null;
  kind: ObservationKind;
  tool_name: string | null;
  tool_input_json: string | null;
  tool_response_text: string | null;
  assistant_message: string | null;
  user_prompt: string | null;
  file_path: string | null;
  captured_at: number;
  /** Partition owner; NULL for ordinary rows and for workspace-memory bots. */
  owner_bot_id: string | null;
  /** Trusted actor (the admitted principal); NULL only for ordinary rows. */
  acting_bot_id: string | null;
}

interface PendingObservation {
  readonly bind: ObservationBindParams;
  readonly capture: ObservationCaptureEvent;
}

function rowToObservation(row: ObservationRow): ObservationQueueRow {
  return {
    id: row.id,
    sessionId: row.session_id,
    workspaceRoot: row.workspace_root,
    promptNumber: row.prompt_number,
    kind: row.kind,
    toolName: row.tool_name,
    toolInputJson:
      redactObservationToolInputJson(row.tool_name, row.tool_input_json) ??
      null,
    toolResponseText:
      redactObservationToolResponseText(
        row.tool_name,
        row.tool_response_text,
      ) ?? null,
    assistantMessage: row.assistant_message,
    userPrompt: row.user_prompt,
    filePath: row.file_path,
    capturedAt: row.captured_at,
    processedAt: row.processed_at,
  };
}

function redactObservationToolResponseText(
  toolName: string | null | undefined,
  toolResponseText: string | null | undefined,
): string | null | undefined {
  if (!toolResponseText || !toolName) return toolResponseText;
  if (!isDesktopControlToolName(toolName)) return toolResponseText;
  return DESKTOP_REDACTED_TEXT;
}

function redactObservationToolInputJson(
  toolName: string | null | undefined,
  toolInputJson: string | null | undefined,
): string | null | undefined {
  if (!toolInputJson || !toolName) return toolInputJson;
  if (!isDesktopSecretTool(toolName)) {
    return toolInputJson;
  }
  try {
    const parsed: unknown = JSON.parse(toolInputJson);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
    ) {
      return JSON.stringify(redactDesktopToolInput(toolName, parsed));
    }
  } catch {
    // Fail closed for malformed/truncated JSON on desktop secret tools.
  }
  return JSON.stringify({ redacted: DESKTOP_REDACTED_TEXT });
}

function rowToDraft(row: ObservationDraftDbRow): ObservationDraftRow {
  return {
    id: row.id,
    kind: row.kind,
    toolName: row.tool_name,
    toolInputJson:
      redactObservationToolInputJson(row.tool_name, row.tool_input_json) ??
      null,
    toolResponseText:
      redactObservationToolResponseText(
        row.tool_name,
        row.tool_response_text,
      ) ?? null,
    assistantMessage: row.assistant_message,
    userPrompt: row.user_prompt,
    filePath: row.file_path,
  };
}

/**
 * Truncate to a UTF-8 byte budget without splitting a multi-byte sequence.
 *
 * `Buffer.byteLength` measures without copying, so the common case — a value
 * already inside the budget — allocates nothing. Only an oversized value pays
 * for the `Buffer.from` copy.
 */
function truncateUtf8(
  value: string | null | undefined,
  maxBytes: number,
): string | null {
  if (value === null || value === undefined) return null;
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  const buf = Buffer.from(value, 'utf8');
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

@injectable()
export class ObservationQueueStore {
  private readonly captureListeners = new Set<ObservationCaptureListener>();

  /** Rows captured but not yet written. Drained by {@link flush}. */
  private pending: PendingObservation[] = [];
  private retryPending = false;
  /**
   * A failing flush is retried every 250 ms; without a limit that is about four
   * warnings a second for as long as persistence stays down.
   */
  private readonly flushWarnings = new RepeatedWarningLimiter();
  /** Failed flush attempts since the last successful one. */
  private failedFlushes = 0;

  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Prepared-statement cache, keyed by SQL text.
   *
   * Invalidated by IDENTITY: {@link SqliteConnectionService.openAndMigrate}
   * builds a NEW `SqliteDatabase` on every open, so a cached statement is stale
   * exactly when `connection.db` is a different object than the one it was
   * prepared against. That is a strictly stronger guard than subscribing to
   * `SqliteConnectionService.onDidOpen`, which by its own contract does not
   * fire for a subscriber that arrived while the connection was already open,
   * and needs no subscription to leak on teardown.
   */
  private readonly statements = new Map<string, SqliteStatement>();
  private cachedDb: SqliteDatabase | null = null;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: CuratorLogger,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: SqliteDbProvider,
    // Optional and trailing (plan seam S3) so the two-argument constructions
    // (search worker, specs) keep compiling. Absent liveness fails closed for
    // bot rows: `flushBatch` drops them and a bot-scope `markProcessed` throws
    // `MEMORY_UNAVAILABLE`. Absent association keeps today's unscoped re-key.
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS, { isOptional: true })
    private readonly liveness: IMemoryOwnerLiveness | null = null,
    @inject(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION, {
      isOptional: true,
    })
    private readonly association: IBotSessionAssociation | null = null,
  ) {}

  /** Rows captured but not yet written. Test/diagnostic accessor. */
  get pendingCount(): number {
    return this.pending.length;
  }

  /**
   * Capture one observation into the pending batch.
   *
   * Named `enqueue`, not `insert`, because it does not write: the row reaches
   * SQLite on the next {@link flush}, which every read of this store performs
   * first. See the class docblock for why.
   *
   * A row whose `sessionId` is empty is refused rather than queued, because
   * such a row is UN-DRAINABLE and UN-REAPABLE by construction: every read path
   * here filters `WHERE session_id = ?` and nothing ever queries `''`, so it is
   * never drained and never marked processed, and it would wait out the whole
   * stuck-row grace window before `ObservationRetentionStore` quarantined it —
   * counted meanwhile by `countUnprocessed` for a session that cannot be curated.
   *
   * `scope` (default ordinary) binds `owner_bot_id` and `acting_bot_id`. A bot
   * row is stored under the admitted `scope.root`, not the caller's
   * `workspaceRoot`, because the bot queue predicate matches on that root. A
   * bot row is only buffered here; `flushBatch` checks its actor's liveness at
   * commit time.
   */
  enqueue(
    row: ObservationQueueInsert,
    scope: QueueScope = ORDINARY_QUEUE_SCOPE,
  ): void {
    // `blankToUndefined` is the refusal predicate AND the normaliser, and the
    // NORMALISED value is what gets bound below. Testing the trimmed id and
    // then binding the raw one is not a style wart — `memories.session_id` is
    // written through `blankToNull` (trimmed), and `memory-search.service.ts`
    // joins the two by handing that value to `peekForSession`, which filters
    // `WHERE session_id = ?` here. Normalising one side of a join and not the
    // other means a padded id writes a row this store can never read back.
    const sessionId = blankToUndefined(row.sessionId);
    if (sessionId === undefined) {
      this.logger.warn(
        '[memory-curator] observation-queue enqueue skipped — empty sessionId',
        { kind: row.kind, workspaceRoot: row.workspaceRoot },
      );
      return;
    }

    if (
      scope.kind === 'bot' &&
      (blankToUndefined(scope.actingBotId) === undefined ||
        blankToUndefined(scope.root) === undefined)
    ) {
      // A bot row without its actor or root could never match a bot scope and
      // must not become ordinary either, so it is refused, like an empty id.
      this.logger.warn(
        '[memory-curator] observation-queue enqueue skipped — incomplete bot scope',
        { kind: row.kind },
      );
      return;
    }

    if (scope.kind === 'bot' && observationHoldsAttachment(row)) {
      // Bot observation fails closed on attached files by exclusion
      // (TASK_2026_2696 A6): the raw row is checked for `<file path="` before
      // the 16 KiB cut below can remove its closing tag, and a row that holds
      // it is never stored. Ordinary rows are unchanged.
      this.logger.warn(
        '[memory-curator] observation-queue enqueue skipped — bot row holds an attached file',
        { kind: row.kind },
      );
      return;
    }

    if (this.pending.length >= MAX_PENDING_ROWS) {
      // Only reachable while the connection is down — a successful flush always
      // empties the buffer. Drop the observation rather than grow without bound.
      this.logger.warn(
        '[memory-curator] observation-queue backlog full — observation dropped',
        { kind: row.kind, pending: this.pending.length },
      );
      return;
    }

    const capturedAt = Date.now();
    const workspaceRoot = scope.kind === 'bot' ? scope.root : row.workspaceRoot;
    this.pending.push({
      bind: {
        session_id: sessionId,
        workspace_root: workspaceRoot,
        prompt_number: row.promptNumber ?? null,
        kind: row.kind,
        tool_name: row.toolName ?? null,
        tool_input_json: truncateUtf8(
          redactObservationToolInputJson(row.toolName, row.toolInputJson),
          OBSERVATION_TOOL_INPUT_MAX_BYTES,
        ),
        tool_response_text: truncateUtf8(
          redactObservationToolResponseText(row.toolName, row.toolResponseText),
          OBSERVATION_TOOL_RESPONSE_MAX_BYTES,
        ),
        assistant_message: truncateUtf8(
          row.assistantMessage,
          OBSERVATION_MESSAGE_MAX_BYTES,
        ),
        user_prompt: truncateUtf8(
          row.userPrompt,
          OBSERVATION_MESSAGE_MAX_BYTES,
        ),
        file_path: row.filePath ?? null,
        captured_at: capturedAt,
        owner_bot_id: scope.kind === 'bot' ? scope.ownerBotId : null,
        acting_bot_id: scope.kind === 'bot' ? scope.actingBotId : null,
      },
      capture: {
        sessionId,
        workspaceRoot,
        kind: row.kind,
        timestamp: capturedAt,
      },
    });

    if (this.pending.length >= FLUSH_THRESHOLD) {
      if (!this.retryPending) this.flushBatch();
      return;
    }
    this.armFlushTimer();
  }

  /**
   * Write all pending rows in bounded transactions, then publish captures.
   *
   * Idempotent and safe to call at any time: with nothing pending it only
   * disarms the timer. Never throws — the capture path is a hook callback with
   * no caller able to act on a persistence failure, so a failed batch is logged
   * and retained for a scheduled retry.
   */
  flush(): void {
    while (this.pending.length > 0 && this.flushBatch()) {
      // Each transaction is capped; stop at the first failed transaction.
    }
  }

  private flushBatch(): boolean {
    this.disarmFlushTimer();
    if (this.pending.length === 0) return true;

    const batch = this.pending.splice(0, MAX_TRANSACTION_ROWS);

    let db: SqliteDatabase;
    try {
      db = this.connection.db;
    } catch (error: unknown) {
      // degradation-audit: reported - warnFlushFailure logs at warn, at most
      // once a minute with a repeat count; the batch is put back in `pending`
      // and a retry flush is scheduled.
      this.warnFlushFailure(
        '[memory-curator] observation-queue flush skipped — persistence unavailable',
        batch.length,
        error,
      );
      this.pending.unshift(...batch);
      this.retryPending = true;
      this.scheduleRemainingFlush(250);
      return false;
    }

    const started = performance.now();
    // Filled inside the transaction; read only after it committed.
    const written: PendingObservation[] = [];
    const deniedActors = new Set<string>();
    let denied = 0;
    try {
      const stmt = this.statement(db, INSERT_SQL);
      const txn = db.transaction(((..._args: unknown[]) => {
        written.length = 0;
        deniedActors.clear();
        denied = 0;
        // Commit-time guard (plan 3.1, F4): liveness is read inside this
        // transaction on the store connection, once per distinct actor, so a
        // tombstone committed before the batch drops that actor's entries.
        const verdicts = new Map<string, boolean>();
        for (const entry of batch) {
          const actor = entry.bind.acting_bot_id;
          if (actor !== null) {
            let live = verdicts.get(actor);
            if (live === undefined) {
              live = this.liveness?.isLive(actor) ?? false;
              verdicts.set(actor, live);
            }
            if (!live) {
              denied += 1;
              deniedActors.add(actor);
              continue;
            }
          }
          stmt.run(entry.bind);
          written.push(entry);
        }
      }) as (...args: unknown[]) => unknown);
      txn();
    } catch (error: unknown) {
      // degradation-audit: reported - warnFlushFailure logs at warn, at most
      // once a minute with a repeat count; the batch is put back in `pending`
      // and a retry flush is scheduled.
      this.warnFlushFailure(
        '[memory-curator] observation-queue flush failed',
        batch.length,
        error,
      );
      this.pending.unshift(...batch);
      this.retryPending = true;
      this.scheduleRemainingFlush(250);
      return false;
    }

    const ms = performance.now() - started;
    if (ms > 50)
      this.logger.warn('[memory-curator] slow observation-queue transaction', {
        rows: batch.length,
        ms,
      });

    if (denied > 0) {
      // the entries of a bot that is not live
      // (tombstoned, or liveness not bound on this host) are dropped by design,
      // not re-queued; logged once per batch with the counts.
      this.logger.warn(
        '[memory-curator] observation-queue dropped entries of a non-live bot',
        {
          dropped: denied,
          actors: deniedActors.size,
          livenessBound: this.liveness !== null,
        },
      );
    }
    for (const entry of written) this.emitCapture(entry.capture);
    if (this.failedFlushes > 0) {
      this.logger.info('[memory-curator] observation-queue flush recovered', {
        failedAttempts: this.failedFlushes,
      });
      this.failedFlushes = 0;
    }
    this.retryPending = false;
    this.scheduleRemainingFlush();
    return true;
  }

  /** Warn about a failed flush without flooding the log while retries repeat. */
  private warnFlushFailure(
    message: string,
    retained: number,
    error: unknown,
  ): void {
    this.failedFlushes += 1;
    const suppressed = this.flushWarnings.admit(message);
    if (suppressed === null) return;
    this.logger.warn(message, {
      retained,
      failedAttempts: this.failedFlushes,
      ...(suppressed > 0 && { suppressedSinceLastWarning: suppressed }),
      error: error instanceof Error ? error.message : String(error),
    });
  }

  /** Flush every bounded transaction before a synchronous read or rekey. */
  private flushAll(): void {
    if (this.pending.length > 0 && this.retryPending) {
      throw new Error('Observation queue persistence failed');
    }
    this.flush();
    if (this.pending.length > 0)
      throw new Error('Observation queue persistence failed');
  }

  /**
   * Flush and release everything this store owns. For host shutdown — the
   * pending batch is written rather than lost, the timer is cleared, and the
   * statement cache is dropped so nothing holds a handle on a closing
   * connection.
   */
  dispose(): void {
    if (this.pending.length > 0 && this.retryPending) return;
    this.flush();
    if (this.pending.length > 0) return;
    this.disarmFlushTimer();
    this.statements.clear();
    this.cachedDb = null;
    this.captureListeners.clear();
  }

  private scheduleRemainingFlush(delayMs = 0): void {
    if (this.pending.length === 0 || this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.retryPending = false;
      this.flushBatch();
    }, delayMs);
    this.flushTimer.unref?.();
  }

  private armFlushTimer(): void {
    if (this.flushTimer !== null) return;
    const timer = setTimeout(() => {
      // Cleared first so the flush's own `disarmFlushTimer` is a no-op rather
      // than clearing a handle that has already fired.
      this.flushTimer = null;
      this.flushBatch();
    }, FLUSH_INTERVAL_MS);
    // Same defect class as commit 5dc525f02: a ref'd timer on a 250 ms loop
    // keeps the CLI's event loop alive after the work is done.
    (timer as unknown as { unref?: () => void }).unref?.();
    this.flushTimer = timer;
  }

  private disarmFlushTimer(): void {
    if (this.flushTimer === null) return;
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  /** Cached `prepare`. See {@link ObservationQueueStore.statements}. */
  private statement(db: SqliteDatabase, sql: string): SqliteStatement {
    if (db !== this.cachedDb) {
      this.statements.clear();
      this.cachedDb = db;
    }
    let stmt = this.statements.get(sql);
    if (stmt === undefined) {
      stmt = db.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }

  onCapture(listener: ObservationCaptureListener): { dispose: () => void } {
    this.captureListeners.add(listener);
    return {
      dispose: () => {
        this.captureListeners.delete(listener);
      },
    };
  }

  private emitCapture(event: ObservationCaptureEvent): void {
    for (const listener of this.captureListeners) {
      try {
        listener(event);
      } catch (err: unknown) {
        this.logger.warn(
          '[memory-curator] observation capture listener threw',
          {
            kind: event.kind,
            error: err instanceof Error ? err.message : String(err),
          },
        );
      }
    }
  }

  /**
   * The unprocessed observations for a session, oldest first.
   *
   * Bounded twice over: by `limit` rows AND by `byteBudget` bytes of
   * `tool_response_text`. Rows are streamed with `iterate()` and the walk stops
   * as soon as the budget is met, so SQLite never converts the rows past the
   * cut into JS strings at all. The row that crosses the budget is INCLUDED —
   * an observation is either whole or absent, never half-read.
   *
   * `scope` (default ordinary) is applied before the LIMIT: an ordinary drain
   * never sees bot rows, and a bot drain sees only its actor, owner and root.
   */
  drainForSession(
    sessionId: string,
    limit = 500,
    byteBudget = OBSERVATION_DRAIN_BYTE_BUDGET,
    scope: QueueScope = ORDINARY_QUEUE_SCOPE,
  ): readonly ObservationDraftRow[] {
    const pred = queueScopePredicate(scope);
    this.flushAll();
    const clamped = Math.max(1, Math.min(2000, limit));
    const budget = Math.max(1, byteBudget);
    const stmt = this.statement(this.connection.db, drainSql(pred.sql));

    const out: ObservationDraftRow[] = [];
    let bytes = 0;
    // `break` inside `for..of` calls the iterator's `return()`, which is what
    // releases better-sqlite3's statement — no manual close needed.
    for (const raw of stmt.iterate(
      sessionId,
      ...pred.params,
      clamped,
    ) as Iterable<ObservationDraftDbRow>) {
      out.push(rowToDraft(raw));
      if (raw.tool_response_text !== null) {
        bytes += Buffer.byteLength(raw.tool_response_text, 'utf8');
      }
      if (bytes >= budget) break;
    }
    return out;
  }

  /**
   * Read-only accessor returning the most recent observation rows for a
   * session, regardless of `processed_at`. Used by `mem:getObservations`
   * to surface trailing context to the renderer without side-effects.
   * `scope` (default ordinary) is applied before the LIMIT.
   */
  peekForSession(
    sessionId: string,
    limit = 50,
    scope: QueueScope = ORDINARY_QUEUE_SCOPE,
  ): readonly ObservationQueueRow[] {
    const pred = queueScopePredicate(scope);
    this.flushAll();
    const clamped = Math.max(1, Math.min(500, limit));
    const rows = this.statement(this.connection.db, peekSql(pred.sql)).all(
      sessionId,
      ...pred.params,
      clamped,
    ) as ObservationRow[];
    const observations = rows.map(rowToObservation);
    // A bot row stored before the enqueue exclusion may hold an attached
    // file (TASK_2026_2696 A6): a bot scope never reads it back.
    return scope.kind === 'bot'
      ? observations.filter((row) => !observationHoldsAttachment(row))
      : observations;
  }

  /**
   * Mark rows processed, in one transaction. Only ids inside `scope` (default
   * ordinary) change. A bot scope first re-checks its actor's liveness inside
   * that transaction (plan 3.1 Liveness, F5 round 3): a refusal throws
   * `OWNER_NOT_LIVE` (`MEMORY_UNAVAILABLE` when no liveness is bound) and marks
   * nothing.
   */
  markProcessed(
    ids: readonly number[],
    scope: QueueScope = ORDINARY_QUEUE_SCOPE,
  ): void {
    if (ids.length === 0) return;
    const pred = queueScopePredicate(scope);
    const now = Date.now();
    const db = this.connection.db;
    const stmt = this.statement(db, markProcessedSql(pred.sql));
    const txn = db.transaction(((..._args: unknown[]) => {
      if (scope.kind === 'bot') this.assertActorLive(scope.actingBotId);
      for (const id of ids) stmt.run(now, id, ...pred.params);
    }) as (...args: unknown[]) => unknown);
    txn();
  }

  /** Same-connection liveness check for a bot-scope write. Throws on refusal. */
  private assertActorLive(actingBotId: string): void {
    if (this.liveness === null) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory ownership is not available on this host',
      );
    }
    if (!this.liveness.isLive(actingBotId)) {
      throw new MemoryOwnershipError(
        'OWNER_NOT_LIVE',
        'The acting bot is no longer live',
      );
    }
  }

  /**
   * Re-point every `observation_queue` row from `fromId` to `toId`.
   *
   * Called synchronously by `MemoryTriggerService.rekeySession` when the SDK
   * resolves a session's canonical UUID, so rows a residual tabId-bearing hook
   * path captured before the resolve become drainable by the UUID-keyed drain
   * (`drainForSession` filters `WHERE session_id = ?`, so an un-migrated row is
   * un-drainable — it would only ever leave the table as a stuck row quarantined
   * by `ObservationRetentionStore`, uncurated). TASK_2026_296 item 6, Part B.
   *
   * The leading {@link flush} is load-bearing, not hygiene: an observation
   * still sitting in the pending batch carries `fromId` in its bind params, and
   * an UPDATE cannot reach it. Flushing first puts it in the table where the
   * UPDATE below finds it.
   *
   * `observation_queue` carries **no UNIQUE constraint on `session_id`**
   * (migration `0016`: the only unique key is the `INTEGER PRIMARY KEY`), so a
   * plain `UPDATE` can never collide the way `skill_synthesis_queue`'s
   * `UNIQUE(session_id, stage)` can. Rows already under `toId` are simply
   * joined by the migrated ones; nothing is dropped and nothing is overwritten.
   *
   * NO id-shape predicate. A tabId is a UUID v4 (`TabId.create()`), so a
   * `LIKE 'tab\_%'` filter would match only the retired legacy format and is
   * wrong by construction — the ids are supplied by the caller, never guessed.
   *
   * Wrapped in a transaction so the statement commits as one unit even though
   * it is a single UPDATE; the surrounding rekey handler holds no `await`, so
   * the in-memory map migration and this write are not separated by a
   * suspension point.
   *
   * Bot provenance (plan 3.1 Re-key, F3/F4). With a session association bound,
   * the same transaction first re-keys the association
   * (`rekeyInTransaction`, which also checks the `from` bot's liveness), then
   * moves only the rows inside `from`'s scope:
   * - no provenance row: ordinary rows only;
   * - an active bot row: rows of that actor at its root (owner = the actor or
   *   NULL for workspace memory). Any other unprocessed row under `from`
   *   throws `PROVENANCE_UNRESOLVED` and rolls back BOTH tables;
   * - a refused row: every row, because the association keeps `to` refused and
   *   a refused session is never drained.
   * A `MemoryOwnershipError` is rethrown after the rollback; the caller's
   * re-key handler logs it. Before it is rethrown, a refused bot re-key whose
   * destination has no provenance row records `to` as refused, so the final
   * id can never resolve as an ordinary session (TASK_2026_2391 review
   * fix 1). Any other failure is logged and rethrown: the caller moves no
   * capture state onto `to` unless this returns. Without an association the
   * re-key is unscoped, as before.
   *
   * @returns the number of rows re-pointed.
   */
  backfillSessionId(fromId: string, toId: string): number {
    const from = blankToUndefined(fromId);
    const to = blankToUndefined(toId);
    if (from === undefined || to === undefined || from === to) return 0;

    this.flushAll();

    const db = this.connection.db;
    let changes: number;
    // Explicit `BEGIN IMMEDIATE` rather than `db.transaction(...)`: the same
    // idiom `SkillQueueStore` uses, so both halves of a rekey commit the same
    // way, and so the write lock is taken up front when two hosts share
    // `~/.ptah/state/ptah.sqlite`.
    db.exec('BEGIN IMMEDIATE');
    try {
      changes = this.rekeyRowsInTransaction(db, from, to);
      db.exec('COMMIT');
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      if (error instanceof MemoryOwnershipError) {
        this.refuseUnknownDestination(from, to, error);
        throw error;
      }
      this.logger.warn('[memory-curator] observation-queue rekey failed', {
        fromId: from,
        toId: to,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    if (changes > 0) {
      this.logger.info('[memory-curator] observation-queue rows re-pointed', {
        fromId: from,
        toId: to,
        changes,
      });
    }
    return changes;
  }

  /**
   * After a refused re-key has rolled back: when `from` is a bot session and
   * `to` has no provenance row, store `to` as refused. Without it `to` would
   * resolve as ordinary, and a late hook or a boot scan under the final id
   * would capture the bot session as ordinary memory. A `to` that already has
   * a row resolves through that row and is left alone: `refuseIfAbsent` is
   * one insert-if-absent statement, so an association another host commits
   * between the rollback and this marker is never revoked (review fix 3).
   */
  private refuseUnknownDestination(
    from: string,
    to: string,
    refusal: MemoryOwnershipError,
  ): void {
    this.refuseDestinationOfBot(from, to, `rekey-refused:${refusal.code}`);
  }

  /**
   * Whether `sessionId` has a bot provenance row. False without a bound
   * association. A failed lookup throws; the caller decides how to fail.
   */
  hasBotProvenance(sessionId: string): boolean {
    const id = blankToUndefined(sessionId);
    if (id === undefined || this.association === null) return false;
    return this.association.get(id) !== null;
  }

  /**
   * Store the re-key destination `to` as refused, with the source's role,
   * when `from` is a bot session and `to` has no provenance row
   * (insert-if-absent). Returns false, and writes nothing, when `from` has no
   * provenance, so an ordinary session's destination is never refused. Also
   * false when no association is bound or it cannot store a refusal. A failed
   * lookup or write throws.
   */
  refuseDestinationOfBot(
    fromId: string,
    toId: string,
    reason: string,
  ): boolean {
    const from = blankToUndefined(fromId);
    const to = blankToUndefined(toId);
    const association = this.association;
    if (from === undefined || to === undefined || association === null) {
      return false;
    }
    const source = association.get(from);
    if (source === null) return false;
    if (association.refuseIfAbsent === undefined) {
      this.logger.warn(
        '[memory-curator] session association cannot store a refused destination',
        { fromId: from, toId: to },
      );
      return false;
    }
    association.refuseIfAbsent(to, reason, source.role);
    return true;
  }

  /** The queue half of {@link backfillSessionId}; runs inside its transaction. */
  private rekeyRowsInTransaction(
    db: SqliteDatabase,
    from: string,
    to: string,
  ): number {
    const association = this.association;
    if (association === null) {
      return Number(this.statement(db, BACKFILL_SQL).run(to, from).changes);
    }
    // Read before the re-key: afterwards `from` is an alias of `to`.
    const provenance = association.get(from);
    association.rekeyInTransaction(from, to);

    const match = rekeyMatch(provenance);
    if (match === null) {
      return Number(this.statement(db, BACKFILL_SQL).run(to, from).changes);
    }
    if (provenance !== null) {
      const stray = this.statement(db, strayUnprocessedSql(match.sql)).get(
        from,
        ...match.params,
      ) as { n: number } | undefined;
      if ((stray?.n ?? 0) > 0) {
        throw new MemoryOwnershipError(
          'PROVENANCE_UNRESOLVED',
          'The session has unprocessed observations outside its bot scope',
        );
      }
    }
    return Number(
      this.statement(db, scopedBackfillSql(match.sql)).run(
        to,
        from,
        ...match.params,
      ).changes,
    );
  }

  countUnprocessed(
    sessionId: string,
    scope: QueueScope = ORDINARY_QUEUE_SCOPE,
  ): number {
    const pred = queueScopePredicate(scope);
    this.flushAll();
    const row = this.statement(
      this.connection.db,
      countUnprocessedSql(pred.sql),
    ).get(sessionId, ...pred.params) as { n: number } | undefined;
    return row?.n ?? 0;
  }

  /**
   * Sessions with unprocessed rows, oldest capture first (TASK_2026_2561,
   * finding B). Every live trigger drains a session it still knows about; the
   * boot-scan recovery pass uses this to find the sessions none of them will
   * ever drain again — one whose last pass stalled or failed after the
   * session ended. Ordinary scope only (default): a bot session's backlog is
   * its own lifecycle's concern, not this pass's.
   *
   * `minOldestCapturedAt` excludes a session whose own oldest row is older
   * than it, before `limit` is applied (TASK_2026_2561 review, second
   * round) — the caller's one-time cutoff and transient-failure bound, so
   * a session already too old to recover never takes one of the limited
   * rows this call can return.
   */
  listDeferredSessions(
    limit: number,
    minOldestCapturedAt: number,
    scope: QueueScope = ORDINARY_QUEUE_SCOPE,
  ): readonly DeferredSessionSummary[] {
    const pred = queueScopePredicate(scope);
    this.flushAll();
    const rows = this.statement(
      this.connection.db,
      deferredSessionsSql(pred.sql),
    ).all(...pred.params, minOldestCapturedAt, Math.max(0, limit)) as {
      session_id: string;
      workspace_root: string | null;
      n: number;
      oldest: number;
    }[];
    return rows.map((r) => ({
      sessionId: r.session_id,
      workspaceRoot: r.workspace_root,
      unprocessedCount: r.n,
      oldestCapturedAt: r.oldest,
    }));
  }
}

/**
 * The rows a re-key of a session with this provenance may move. `null` means
 * every row (a refused session). An active bot row matches its actor at its
 * root with either owner a queue scope of that actor can carry: the actor
 * itself (private memory) or NULL (workspace memory). Provenance does not
 * record the memory scope, and both forms belong to the same trusted actor.
 */
function rekeyMatch(
  provenance: BotSessionProvenance | null,
): SqlFragment | null {
  if (provenance === null) return queueScopePredicate(ORDINARY_QUEUE_SCOPE);
  if (provenance.state !== 'active') return null;
  const base = {
    kind: 'bot',
    actingBotId: provenance.botId,
    root: provenance.workspaceRoot,
  } as const;
  const owned = queueScopePredicate({ ...base, ownerBotId: provenance.botId });
  const shared = queueScopePredicate({ ...base, ownerBotId: null });
  return {
    sql: `(${owned.sql}) OR (${shared.sql})`,
    params: [...owned.params, ...shared.params],
  };
}
