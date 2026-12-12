/**
 * Tasks namespace builder — exposes `.ptah/specs/` to the agent as MCP tools
 * (TASK_2026_179, step 17).
 *
 * ## Why this namespace is ALWAYS ON
 *
 * It is deliberately not registered as a toggleable namespace and never appears
 * in `disabledMcpNamespaces`. The whole failure this task set exists to fix is
 * task folders going silently missing because agents wrote task metadata by
 * hand. Giving agents a real, validated write path only helps if that path is
 * present on every runtime, in every configuration — a tool an agent cannot
 * rely on being there is a tool it will route around.
 *
 * ## There is NO `set_section` tool, and that is the point
 *
 * The contract splits ownership: `task.md` is machine-owned METADATA, and
 * `context.md` and its siblings are agent-owned PROSE. This namespace can
 * therefore create a task, move its status, and read it back — and it has no
 * ability whatsoever to write prose into the carrier. A section-writing tool
 * would collapse that boundary in one step: it would put agent narrative onto
 * the exact file the Tasks board mutates, which is how the original
 * lost-status bug happens. Agents write prose with their ordinary file tools,
 * into `context.md`, where nothing else is writing.
 *
 * ## Degradation
 *
 * Every collaborator is resolved through a lazy getter and every method
 * degrades to a typed `{ error }` result rather than throwing, so a host
 * without the task-spec services registered reports the fact instead of
 * killing the tool call. Same shape as `memory-namespace.builder.ts`.
 */

import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { z } from 'zod';
import { realpath } from 'node:fs/promises';
import { isAbsolute, normalize } from 'node:path';
import type { TaskStatusTransition } from '@ptah-extension/task-specs';
import { execGit, WORKTREE_GIT_TIMEOUT_MS } from '@ptah-extension/vscode-core';
import { buildTaskCloseOutNamespace, type TaskCloseOutDeps, type TaskCloseOutNamespace } from './task-close-out.namespace';
import {
  LabelSchema,
  TASK_METADATA_PATCH_SHAPE,
  TaskIdRefSchema,
} from '@ptah-extension/shared/schemas';
import {
  CONTEXT_FILE,
  EMPTY_TASK_FILTER,
  MAX_LABELS_PER_TASK,
  TASK_ESTIMATES,
  TASK_STATUSES,
  TASK_TYPES,
  buildTaskGraph,
  filterTasks,
  mergeStatusTypeFacets,
  parseWorktreeList,
  type ExcludedTaskFolder,
  type TaskChildRollup,
  type TaskEndRunRecord,
  type TaskEstimate,
  type TaskMetadataPatch,
  type TaskSpecDetail,
  type TaskSpecSummary,
  type TaskStatus,
  type TaskType,
} from '@ptah-extension/shared';

// ---------------------------------------------------------------------------
// Narrow structural collaborators
// ---------------------------------------------------------------------------
//
// Declared here as the minimum surface this namespace actually calls, rather
// than importing the concrete service classes. Same reasoning as
// `harness-namespace.builder.ts`: it keeps the builder unit-testable without a
// DI container, and it keeps the coupling to `task-specs` at exactly one site
// (`ptah-api-builder.service.ts`, which does the injecting).

/** The subset of `TaskWriterService` this namespace uses. */
export interface TaskSpecWriterLike {
  create(
    workspaceRoot: string,
    input: {
      title: string;
      type: TaskType;
      description?: string;
      dependsOn?: string[];
      executor?: string;
      /**
       * Optional metadata written at creation time.
       *
       * This path never dropped them at the CALL: `create` forwards the whole
       * parsed args object, so the five fields were already arriving. They
       * were discarded one layer down, by `TaskWriterService.create`, which
       * did not map them into `renderTaskMd`. Declaring them here makes the
       * collaborator type say what the schema and the writer now both agree
       * on, rather than staying silent about fields it forwards.
       */
      labels?: readonly string[];
      estimate?: TaskEstimate;
      parent?: string;
      duplicates?: readonly string[];
      relatesTo?: readonly string[];
    },
    options: {
      requestId: string;
      preClaimDeadlineMs: number;
      responseDeadlineMs: number;
    },
  ): Promise<
    | { success: true; task: TaskSpecSummary; requestId: string; indexPending?: true }
    | {
        success: false;
        requestId: string;
        error: {
          code: string;
          message: string;
          phase?: string;
          deadlineMs?: number;
          outcome?: 'no-claim' | 'unknown';
        };
      }
  >;
  /**
   * The single metadata write. `update` routes through this for STATUS too, so
   * an agent moving a status and an agent adding a label share one conflict
   * domain rather than two divergent write paths.
   */
  updateMetadata(
    workspaceRoot: string,
    taskId: string,
    patch: TaskMetadataPatch,
  ): Promise<
    | { success: true; task: TaskSpecSummary; previousStatus?: TaskStatus; committedStatus?: TaskStatus }
    | { success: false; error: { code: string; message: string } }
  >;
}

/** The subset of `TaskIndexService` this namespace uses. */
export interface TaskSpecIndexLike {
  ensureStarted(workspaceRoot: string): Promise<void>;
  list(
    workspaceRoot: string,
    filters?: { status?: TaskStatus[]; type?: TaskType[] },
  ): Promise<{
    tasks: TaskSpecSummary[];
    excluded: ExcludedTaskFolder[];
    excludedCount: number;
    specsDirExists: boolean;
  }>;
  getDetail(
    workspaceRoot: string,
    taskId: string,
  ): Promise<TaskSpecDetail | null>;
}

/**
 * The subset of the task-end hook's `TaskEndRunReader` this namespace uses
 * (TASK_2026_886). Structural, so `vscode-lm-tools` never imports
 * `@ptah-extension/task-end-hook`: `ptah-api-builder.service.ts` injects the
 * reader by its interned `Symbol.for` token. `null` means the task has no
 * task-end run yet.
 */
export interface TaskEndRunReaderLike {
  latestForTask(workspaceRoot: string, taskId: string): TaskEndRunRecord | null;
}

export interface TasksNamespaceDependencies extends TaskCloseOutDeps {
  onStatusTransition?: (event: TaskStatusTransition) => void;
  /**
   * Fired after a successful `ptah_task_create` when the call carried a
   * caller session id (TASK_2026_2415). Lets the composition root link the
   * new task to the calling session's own worktree/branch, mirroring what
   * `recordAgentStartedSession` already does when a session is spawned with
   * an explicit `taskId`.
   */
  onTaskCreated?: (event: {
    sessionId: string;
    workspaceRoot: string;
    taskId: string;
    /** The caller's explicit `worktreePath` arg, when given (TASK_2026_2415). */
    worktreePath?: string;
  }) => void | Promise<void>;
  getWriter: () => TaskSpecWriterLike | undefined;
  getIndex: () => TaskSpecIndexLike | undefined;
  getWorkspaceRoot: () => string;
  logger?: TaskCloseOutDeps['logger'] & {
    debug?(message: string, error: unknown): void;
    info?(message: string, metadata?: Record<string, unknown>): void;
  };
  /**
   * The task-end run reader. Optional: only the Electron host registers the
   * hook, so VS Code and the CLI engine build this namespace without it, and
   * `ptah_task_get` then carries no `endHook` field.
   */
  getEndHookReader?: () => TaskEndRunReaderLike | undefined;
  /**
   * The worktree path the caller session is linked to, or `null` when the
   * store is unbound or the session has no link (D15, 0f.7). Receives the raw
   * caller id `create`/`update` got, possibly absent or a native tab id; the
   * binding resolves it to the canonical session. Throwing signals a failed
   * bound-store lookup so the guard fails closed rather than writing to the
   * default root. Optional: hosts without a session-organization store omit
   * it, which leaves the default-root guard inactive.
   */
  getSessionWorktree?: (callerSessionId: string | undefined) => Promise<string | null> | string | null;
}

// ---------------------------------------------------------------------------
// Zod boundary — these args arrive as untrusted JSON from an agent
// ---------------------------------------------------------------------------

const statusEnum = z.enum(TASK_STATUSES);
const typeEnum = z.enum(TASK_TYPES);
const estimateEnum = z.enum(TASK_ESTIMATES);

/**
 * `taskId` is a FOLDER NAME and gets joined onto `.ptah/specs` before a write.
 * Constraining it to a single path segment is a containment guarantee, not
 * cosmetics: a `..` or a separator would let a tool call steer that write
 * anywhere on disk.
 *
 * This is the SHARED guard, not a local restatement. The previous local check
 * tested only `'/'`, `'\\'` and an exact `'..'`, so `" .. "`, `"   "`, `"C:"`,
 * the drive-relative `"C:NAME"` and an embedded NUL all passed it — while the
 * frontmatter parser's guard over the same class of value rejected every one.
 * An agent is exactly the caller that produces those shapes.
 */
const taskIdSchema = TaskIdRefSchema;
const worktreePathSchema = z.string().trim().min(1).refine(isAbsolute, {
  message: 'worktreePath must be an absolute path',
});
const createRequestIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);

export const TaskCreateArgsSchema = z.object({
  worktreePath: worktreePathSchema.optional(),
  requestId: createRequestIdSchema.optional(),
  title: z.string().min(1),
  type: typeEnum,
  description: z.string().optional(),
  dependsOn: z.array(z.string().min(1)).optional(),
  executor: z.string().optional(),
  /**
   * Optional metadata. `labels` uses the SHARED `LabelSchema` and its
   * per-task cap so an agent creating a task cannot bypass limits that
   * `ptah_task_update` would enforce a second later; every relation value
   * reuses `taskIdSchema` for the same containment reason it exists for
   * `taskId` — these are folder names, and an agent is exactly the kind of
   * caller that will hand back a path.
   */
  labels: z.array(LabelSchema).max(MAX_LABELS_PER_TASK).optional(),
  estimate: estimateEnum.optional(),
  parent: taskIdSchema.optional(),
  duplicates: z.array(taskIdSchema).optional(),
  relatesTo: z.array(taskIdSchema).optional(),
});

/**
 * `ptah_task_update` — status OR metadata, in one call, one conflict domain.
 *
 * The patch half is `.extend`ed from the shared shape rather than restated, so
 * this tool and `tasks:updateMetadata` cannot enforce different limits. The
 * argument object stays FLAT (`{ taskId, status, labels, … }`) because that is
 * the shape agents already call it with; nesting the patch would break every
 * existing call for no gain.
 *
 * The refinement is what keeps `status` from silently becoming optional: an
 * update naming only a `taskId` used to be a type error and must stay a
 * rejection, not a write that refreshes `updated` and changes nothing.
 */
export const TaskUpdateArgsSchema = z
  .object({ taskId: taskIdSchema, worktreePath: worktreePathSchema.optional() })
  .extend(TASK_METADATA_PATCH_SHAPE)
  .refine(
    (args) =>
      Object.entries(args).some(
        ([key, value]) => key !== 'taskId' && key !== 'worktreePath' && value !== undefined,
      ),
    { message: 'give at least one field to change (status, labels, …)' },
  );

export const TaskGetArgsSchema = z.object({ taskId: taskIdSchema, worktreePath: worktreePathSchema.optional() });

/** Rows per `ptah_task_list` page when the agent names no `limit`. */
export const TASK_LIST_DEFAULT_LIMIT = 25;
/** The largest page an agent may ask for. */
export const TASK_LIST_MAX_LIMIT = 200;
/** Entries shown per list in `ptah_task_check`; the totals count the rest. */
export const TASK_CHECK_ENTRY_CAP = 50;

/**
 * `ptah_task_list` arguments. An unbounded list returned 223,297 characters
 * for 235 tasks live, so the page is bounded by default and the per-row
 * `description` is opt-in (`fields: 'full'`).
 *
 * `cursor` is opaque to the agent. Its shape (length, alphabet, payload) is
 * checked by {@link decodeListCursor}, not here, so every bad cursor gets the
 * one INVALID_CURSOR refusal rather than a generic argument error.
 */
export const TaskListArgsSchema = z.object({
  worktreePath: worktreePathSchema.optional(),
  status: z.array(statusEnum).optional(),
  type: z.array(typeEnum).optional(),
  showArchived: z.boolean().optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(TASK_LIST_MAX_LIMIT)
    .default(TASK_LIST_DEFAULT_LIMIT),
  cursor: z.string().optional(),
  fields: z.enum(['summary', 'full']).default('summary'),
});

/**
 * Longest cursor string accepted. Every field of a minted cursor is fixed
 * width (the anchor id is carried as a hash, never verbatim), so a minted
 * cursor stays near 140 chars whatever the folder name — well inside this.
 */
const TASK_LIST_CURSOR_MAX_LENGTH = 512;

const hex16 = z.string().regex(/^[0-9a-f]{16}$/);

/**
 * The decoded cursor, every field fixed-width:
 * - `c`: the anchor row's `created` instant in epoch ms, or null when undated;
 * - `a`: a hash of the anchor row's id (the last row the previous page gave);
 * - `h`: a fingerprint of the ids sharing `c` that sort at or before the
 *   anchor, over the UNFILTERED task list;
 * - `s`: an HMAC over the other fields with a per-process key, so only a
 *   cursor this process issued is accepted.
 * `v` versions the encoding so a cursor of another format is refused.
 */
const TaskListCursorSchema = z
  .object({
    v: z.literal(3),
    c: z
      .number()
      .int()
      .min(-8_640_000_000_000_000)
      .max(8_640_000_000_000_000)
      .nullable(),
    a: hex16,
    h: hex16,
    s: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  })
  .strict();

/**
 * Signs cursors. Per process: a cursor survives any number of calls to the
 * same host but not a restart (it is then refused with INVALID_CURSOR and the
 * agent restarts the walk) — the price of an opaque, stateless token with no
 * issued-cursor table to grow or expire.
 */
const CURSOR_SIGNING_KEY = randomBytes(32);

type TaskListCursor = z.infer<typeof TaskListCursorSchema>;

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type TaskMutationResult =
  | { ok: true; task: TaskSpecSummary; note?: string; requestId?: string; indexPending?: true }
  | {
      ok: false;
      error: string;
      code?: string;
      requestId?: string;
      phase?: string;
      deadlineMs?: number;
      outcome?: 'no-claim' | 'unknown';
    };

/**
 * The relations a task did not author, plus its child rollup.
 *
 * Handed to the agent alongside the task so it never has to do graph maths
 * over `ptah_task_list` output to answer "what blocks this?" or "how many of
 * its children are done?". Everything here is DERIVED and recomputed on every
 * read — none of it is a frontmatter key, and writing one back would create a
 * second authored side that can disagree with the first.
 */
export interface TaskDerivedRelations {
  /** Tasks whose honoured `parent` is this task, id-sorted. */
  children: string[];
  /** Counts over {@link children}. Absent when the task has none. */
  childRollup?: TaskChildRollup;
  /** The parent claim that was actually honoured, if any. */
  effectiveParent?: string;
  /** Tasks that declare a `depends_on` on this one. */
  blocks: string[];
  /** Tasks that declare this one a duplicate. */
  duplicatedBy: string[];
  /** Symmetric closure of `relates_to`: authored first, then derived. */
  related: string[];
  /** This task's `depends_on` entries that are neither done nor cancelled. */
  unmetDependencies: string[];
}

export type TaskGetResult =
  | {
      ok: true;
      task: TaskSpecDetail;
      derived: TaskDerivedRelations;
      /**
       * The task's latest task-end run (TASK_2026_886), `null` when it has
       * none. Absent when the host has no reader or the read failed: the
       * end-hook block never fails the task read itself.
       */
      endHook?: TaskEndRunRecord | null;
    }
  | { ok: false; error: string; code?: string };

/**
 * One `fields: 'summary'` row: enough to pick a task, reuse a label or find
 * the newest id. Dropped relative to {@link TaskSpecSummary}: `description`
 * (most of the bytes), `folderName` (always equal to `id`), and
 * `validationIssues` (`frontmatterValid: false` still flags a task that has
 * any; `ptah_task_get` and `ptah_task_check` carry them). Optional metadata
 * appears only when set, relation arrays only when non-empty, and
 * `frontmatterValid` only when false — 25 rows must fit the 8k-char default
 * budget (User Decision 2), and a `true` on every row spends ~600 of it.
 */
export interface TaskListSummaryRow {
  id: string;
  status: TaskStatus;
  type: TaskType | null;
  title: string;
  labels: string[];
  estimate?: TaskEstimate;
  parent?: string;
  executor?: string;
  dependsOn?: string[];
  duplicates?: string[];
  relatesTo?: string[];
  created: string | null;
  updated: string | null;
  frontmatterValid?: false;
}

/**
 * Stands in for a row that does not fit the result budget even alone (a
 * very long description under `fields: 'full'`), so paging still advances.
 */
export interface TaskListOversizedRow {
  id: string;
  oversized: true;
}

interface TaskListPageCommon {
  ok: true;
  /** Rows on this page — may be under `limit` when the budget is reached. */
  count: number;
  /** Tasks matching the filters, across all pages. */
  total: number;
  /** Present when more rows follow; pass it back as `cursor`. */
  nextCursor?: string;
  /** Present only when the page holds a {@link TaskListOversizedRow}. */
  note?: string;
  excludedCount: number;
  specsDirExists: boolean;
}

export type TaskListResult =
  | (TaskListPageCommon &
      (
        | {
            fields: 'summary';
            tasks: Array<TaskListSummaryRow | TaskListOversizedRow>;
          }
        | {
            fields: 'full';
            tasks: Array<TaskSpecSummary | TaskListOversizedRow>;
          }
      ))
  | { ok: false; error: string; code?: string };

/**
 * A health report for the whole spec tree.
 *
 * `excluded` carries skipped folders BY NAME with their typed reason. A bare
 * count is what made these folders invisible in the first place — the agent
 * running `check` needs to know WHICH folder and WHY to do anything about it.
 *
 * Both lists are capped at {@link TASK_CHECK_ENTRY_CAP} entries so a badly
 * broken tree cannot flood the caller; `invalidTotal` / `excludedTotal` give
 * the full counts, and `healthy` is decided on the full set, never the page.
 */
export type TaskCheckResult =
  | {
      ok: true;
      healthy: boolean;
      taskCount: number;
      excluded: ExcludedTaskFolder[];
      excludedTotal: number;
      invalid: Array<{
        taskId: string;
        issues: Array<{ field: string; code: string; message: string }>;
      }>;
      invalidTotal: number;
      specsDirExists: boolean;
    }
  | { ok: false; error: string };

/**
 * How the caller will deliver a page. The MCP dispatcher passes its
 * result-budget test, so a page holds only as many WHOLE rows as survive the
 * budget step unchanged; without it (`execute_code`), `limit` alone bounds
 * the page.
 */
export interface TaskListOptions {
  fits?: (text: string) => boolean;
}

export interface TasksNamespace extends TaskCloseOutNamespace {
  create(args: unknown, callerSessionId?: string): Promise<TaskMutationResult>;
  update(args: unknown, callerSessionId?: string): Promise<TaskMutationResult>;
  get(args: unknown): Promise<TaskGetResult>;
  list(args?: unknown, options?: TaskListOptions): Promise<TaskListResult>;
  check(args?: unknown): Promise<TaskCheckResult>;
}

/**
 * Project one task's derived relations out of the shared graph.
 *
 * Arrays are copied out of the graph's readonly maps because the result
 * crosses a tool boundary and is JSON-serialized by the caller; handing out
 * the graph's own arrays would let a consumer mutate a structure the next read
 * rebuilds from scratch anyway.
 */
function deriveFor(
  tasks: readonly TaskSpecSummary[],
  taskId: string,
): TaskDerivedRelations {
  const graph = buildTaskGraph(tasks);
  const rollup = graph.rollup.get(taskId);
  return {
    children: [...(graph.children.get(taskId) ?? [])],
    ...(rollup === undefined ? {} : { childRollup: rollup }),
    ...(graph.effectiveParent.has(taskId)
      ? { effectiveParent: graph.effectiveParent.get(taskId) }
      : {}),
    blocks: [...(graph.blocks.get(taskId) ?? [])],
    duplicatedBy: [...(graph.duplicatedBy.get(taskId) ?? [])],
    related: [...(graph.related.get(taskId) ?? [])],
    unmetDependencies: [...(graph.unmetDependencies.get(taskId) ?? [])],
  };
}

/** Render a Zod failure as one readable line for the agent. */
function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}

// ---------------------------------------------------------------------------
// ptah_task_list paging
// ---------------------------------------------------------------------------
//
// Order: newest `created` INSTANT first (parsed, so `+02:00` and `Z` spellings
// compare as the times they are), undated rows last, ties broken by `id` — a
// TOTAL order because `id` is the folder name and therefore unique. The
// namespace sorts itself rather than trusting the index's order, so paging
// does not depend on which store backs the index.
//
// The cursor is keyset, not an offset: it names the last row returned, and the
// next page is every matching row that sorts strictly after it. An offset
// would skip a row whenever an earlier one was deleted; a keyset does not.
//
// Identity is checked on the UNFILTERED list, read once per call; the status
// and type filters are applied afterwards with the shared `filterTasks`. So a
// returned task that stops matching the filter (a backlog task completed
// mid-walk) changes nothing the cursor depends on, and the walk continues.
//
// The one mutable part of the key is `id`: renaming a folder changes it. A
// rename keeps `created`, so it can only move a row WITHIN its own
// same-instant group — and only the cursor's own group straddles the page
// boundary. The cursor therefore carries `h`, a fingerprint of that group's
// ids at or before the anchor. If one of them was renamed, added or removed,
// or the anchor itself is gone, the call is refused with INVALID_CURSOR
// instead of silently skipping or repeating a row. Guarantees, pinned by spec:
//  - no row is returned twice across one walk, and no row that existed for
//    the whole walk is skipped: a rename across the boundary is refused;
//  - changes in any other group need no check — a renamed row stays in its
//    group, entirely before or entirely after the cursor;
//  - a status/type change never invalidates the cursor;
//  - a task added mid-walk appears only if it sorts after the cursor (a new
//    task, being newest, normally sorts before it and is not shown);
//  - a cursor past the last matching row yields an empty page, no nextCursor;
//  - an altered or fabricated cursor fails the HMAC and is refused.
// Residual: `created` is not writable through `ptah_task_update`; hand-editing
// it mid-walk can move that one row across the cursor.

type ListSortKey = { at: number | null; id: string };

/** Epoch ms of a `created` value, or null when absent or unparseable. */
function instantOf(created: string | null): number | null {
  if (created === null) return null;
  const at = Date.parse(created);
  return Number.isNaN(at) ? null : at;
}

function compareListKeys(a: ListSortKey, b: ListSortKey): number {
  if (a.at !== b.at) {
    if (a.at === null) return 1;
    if (b.at === null) return -1;
    return a.at < b.at ? 1 : -1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

interface KeyedTask {
  key: ListSortKey;
  task: TaskSpecSummary;
}

function hash16(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/**
 * Fingerprint of the rows in the UNFILTERED `all` that share `key`'s instant
 * and sort at or before it: the part of the cursor's group already passed.
 */
function groupFingerprint(all: readonly KeyedTask[], key: ListSortKey): string {
  return hash16(
    all
      .filter((row) => row.key.at === key.at && row.key.id <= key.id)
      .map((row) => row.key.id)
      .join('\n'),
  );
}

function signCursor(c: number | null, a: string, h: string): string {
  return createHmac('sha256', CURSOR_SIGNING_KEY)
    .update(`3|${c === null ? '-' : String(c)}|${a}|${h}`)
    .digest('base64url')
    .slice(0, 22);
}

function encodeListCursor(all: readonly KeyedTask[], key: ListSortKey): string {
  const a = hash16(key.id);
  const h = groupFingerprint(all, key);
  const cursor: TaskListCursor = {
    v: 3,
    c: key.at,
    a,
    h,
    s: signCursor(key.at, a, h),
  };
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/**
 * The anchor row of a verified cursor in the current UNFILTERED list, or
 * null when the anchor is gone or its group changed around it.
 */
function resolveAnchor(
  all: readonly KeyedTask[],
  cursor: TaskListCursor,
): ListSortKey | null {
  const anchor = all.find(
    (row) => row.key.at === cursor.c && hash16(row.key.id) === cursor.a,
  );
  if (anchor === undefined) return null;
  return groupFingerprint(all, anchor.key) === cursor.h ? anchor.key : null;
}

/**
 * Decode a cursor this process issued, or `null` for anything else:
 * malformed, altered, fabricated, or signed by an earlier process.
 */
function decodeListCursor(raw: string): TaskListCursor | null {
  if (
    raw.length === 0 ||
    raw.length > TASK_LIST_CURSOR_MAX_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(raw)
  ) {
    return null;
  }
  const bytes = Buffer.from(raw, 'base64url');
  // Canonical only: Node's decoder skips characters it cannot read, so a
  // corrupted cursor could otherwise decode to a neighbouring valid one.
  if (bytes.toString('base64url') !== raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    // degradation-audit: reported — not base64url JSON at all; `list` turns
    // this null into an INVALID_CURSOR tool error. The parser's message adds
    // nothing an agent can act on.
    return null;
  }
  const parsed = TaskListCursorSchema.safeParse(json);
  if (!parsed.success) return null;
  const { c, a, h, s: signature } = parsed.data;
  const expected = Buffer.from(signCursor(c, a, h), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  // `timingSafeEqual` throws on unequal lengths; a length mismatch is simply
  // a wrong signature.
  return expected.length === given.length && timingSafeEqual(expected, given)
    ? parsed.data
    : null;
}

/** Largest `n` in `[0, max]` with `fits(n)` (`fits` monotone; `fits(0)` untested). */
function largestFitting(max: number, fits: (n: number) => boolean): number {
  let low = 0;
  let high = max;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

const INVALID_CURSOR_MESSAGE =
  'cursor is not usable: it was not returned by this tool, was altered, or ' +
  'the tasks around its position were renamed, added or removed since. ' +
  'omit cursor to restart at the first page.';

const OVERSIZED_ROW_NOTE =
  'A row too large for one response is shown as { id, oversized: true }; ' +
  'read it with ptah_task_get.';

function toSummaryRow(task: TaskSpecSummary): TaskListSummaryRow {
  return {
    id: task.id,
    status: task.status,
    type: task.type,
    title: task.title,
    labels: task.labels,
    ...(task.estimate === undefined ? {} : { estimate: task.estimate }),
    ...(task.parent === undefined ? {} : { parent: task.parent }),
    ...(task.executor === undefined ? {} : { executor: task.executor }),
    ...(task.dependsOn.length > 0 ? { dependsOn: task.dependsOn } : {}),
    ...(task.duplicates.length > 0 ? { duplicates: task.duplicates } : {}),
    ...(task.relatesTo.length > 0 ? { relatesTo: task.relatesTo } : {}),
    created: task.created,
    updated: task.updated,
    ...(task.frontmatterValid ? {} : { frontmatterValid: false as const }),
  };
}

const TASK_CREATE_PRE_CLAIM_BUDGET_MS = 10_000;
const TASK_CREATE_RESPONSE_BUDGET_MS = 15_000;

/**
 * A create never waits for the task index to start.
 *
 * A cold start of a root never seen before (a new worktree) measured 30-40 s
 * on a repository with ~2400 task folders, far past the pre-claim budget, and
 * any wait here spends the same absolute deadline the writer needs for its
 * required pre-claim work. The carrier file is the source of truth and the
 * writer notifies the index after the write (joining the same start), so the
 * create only launches the start and goes straight to the writer.
 */

interface TaskCreateReadinessContext {
  readonly requestId: string;
  readonly preClaimDeadlineMs: number;
}

/** The readiness sub-steps a create reports when its deadline expires. */
type ReadinessStep =
  | 'realpath'
  | 'gitWorktreeList'
  | 'worktreeRealpath';

/** Per-call readiness trace: the step in flight and the time spent per step. */
interface ReadinessTrace {
  step: ReadinessStep | undefined;
  readonly durationsMs: Partial<Record<ReadinessStep, number>>;
  /** Set when the index start was launched in the background, not awaited. */
  indexStart?: 'pending';
}

async function timedStep<T>(
  trace: ReadinessTrace,
  step: ReadinessStep,
  run: () => Promise<T>,
): Promise<T> {
  trace.step = step;
  const started = Date.now();
  try {
    return await run();
  } finally {
    trace.durationsMs[step] =
      (trace.durationsMs[step] ?? 0) + (Date.now() - started);
  }
}

function readinessTimeout(
  context: TaskCreateReadinessContext,
  step?: ReadinessStep,
): Error {
  const error = new Error(
    step
      ? `Task create timed out during readiness (step ${step}).`
      : 'Task create timed out during readiness.',
  );
  error.name = 'TASK_CREATE_TIMEOUT';
  Object.assign(error, {
    code: 'TASK_CREATE_TIMEOUT',
    phase: step ? `readiness:${step}` : 'readiness',
    deadlineMs: context.preClaimDeadlineMs,
    outcome: 'no-claim',
  });
  return error;
}

function readinessPhaseOf(error: unknown): string {
  const phase = (error as Error & { phase?: unknown }).phase;
  return typeof phase === 'string' ? phase : 'readiness';
}

/**
 * Launch the index start for `root` without waiting for it. Never throws and
 * never rejects: the start keeps running in the background and the writer's
 * post-write notification joins it.
 */
function startIndexInBackground(
  index: TaskSpecIndexLike,
  root: string,
  onFailed: (error: unknown) => void,
): void {
  void Promise.resolve()
    .then(() => index.ensureStarted(root))
    .then(undefined, (error: unknown) => {
      // Optional capability: a cold or failing index is
      // not a reason to refuse a create; the carrier file is the source of
      // truth and the writer notifies the index after the write. The failure
      // is reported through `onFailed` (a log line with the request id).
      onFailed(error);
    });
}

function isReadinessTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as Error & { code?: string }).code === 'TASK_CREATE_TIMEOUT'
  );
}

async function withinReadinessDeadline<T>(
  context: TaskCreateReadinessContext,
  trace: ReadinessTrace,
  run: () => Promise<T>,
): Promise<T> {
  const remaining = context.preClaimDeadlineMs - Date.now();
  if (remaining <= 0) throw readinessTimeout(context, trace.step);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(readinessTimeout(context, trace.step)),
      remaining,
    );
    timer.unref?.();
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function buildTasksNamespace(
  deps: TasksNamespaceDependencies,
): TasksNamespace {
  /**
   * Resolve the collaborators plus a workspace root, or explain what is
   * missing. Warming the index here (rather than per-method) keeps the derived
   * board in step with a write the agent is about to make.
   */
  type ReadyResult =
    | {
        ok: true;
        root: string;
        writer?: TaskSpecWriterLike;
        index?: TaskSpecIndexLike;
      }
    | {
        ok: false;
        error: string;
        code?: string;
        phase?: string;
        deadlineMs?: number;
        outcome?: 'no-claim';
      };

  const logReadinessPhase = (
    context: TaskCreateReadinessContext,
    event: 'start' | 'end',
    started: number,
    outcome?: 'ok' | 'timeout' | 'error',
    trace?: ReadinessTrace,
  ): void => {
    try {
      const now = Date.now();
      deps.logger?.info?.('[tasks] task create phase', {
        requestId: context.requestId,
        phase: 'readiness',
        event,
        startedAt: new Date(started).toISOString(),
        endedAt: event === 'end' ? new Date(now).toISOString() : undefined,
        durationMs: event === 'end' ? now - started : undefined,
        deadlineMs: context.preClaimDeadlineMs,
        outcome,
        // Sub-step ids and durations only: enough to name the slow step.
        ...(trace && event === 'end'
          ? {
              ...(outcome === 'timeout' && trace.step
                ? { slowStep: trace.step }
                : {}),
              stepsMs: { ...trace.durationsMs },
              ...(trace.indexStart ? { indexStart: trace.indexStart } : {}),
            }
          : {}),
      });
    } catch {
      // Phase tracing is diagnostic and must not change task creation.
    }
  };

  const canonicalPath = async (value: string): Promise<string> => {
    const resolved = normalize(await realpath(value));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };

  type DefaultRootGuardResult =
    | { readonly allow: true }
    | {
        readonly allow: false;
        readonly code: 'WORKTREE_REQUIRED';
        readonly error: string;
      };

  /**
   * D15 default-root guard (0f.7): refuses a mutation that omits
   * `worktreePath` when the caller session is linked to another worktree, when
   * its linked worktree or the workspace root cannot be canonicalized on disk,
   * or when a bound session store lookup fails. Only an unbound store
   * (`getSessionWorktree` omitted), an absent link (`null`), or a linked
   * worktree that canonicalizes to the workspace root leaves the guard
   * inactive.
   */
  const checkDefaultRootGuard = async (
    workspaceRoot: string,
    callerSessionId: string | undefined,
  ): Promise<DefaultRootGuardResult> => {
    if (!deps.getSessionWorktree) return { allow: true };
    let sessionWorktree: string | null;
    try {
      sessionWorktree = await deps.getSessionWorktree(callerSessionId);
    } catch {
      return {
        allow: false,
        code: 'WORKTREE_REQUIRED',
        error:
          'Could not verify the caller session worktree because the session store lookup failed. Pass worktreePath explicitly.',
      };
    }
    if (!sessionWorktree) return { allow: true };

    let canonicalSession: string;
    try {
      canonicalSession = await canonicalPath(sessionWorktree);
    } catch {
      return {
        allow: false,
        code: 'WORKTREE_REQUIRED',
        error: `This session is linked to '${sessionWorktree}', which could not be resolved on disk. Pass worktreePath explicitly.`,
      };
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = await canonicalPath(workspaceRoot);
    } catch {
      return {
        allow: false,
        code: 'WORKTREE_REQUIRED',
        error: `Could not canonicalize workspace root while verifying linked worktree '${sessionWorktree}'. Pass worktreePath explicitly.`,
      };
    }

    if (canonicalSession === canonicalRoot) return { allow: true };
    return {
      allow: false,
      code: 'WORKTREE_REQUIRED',
      error: `This session works in ${sessionWorktree}. Pass worktreePath: '${sessionWorktree}'.`,
    };
  };

  const ready = async (
    worktreePath?: string,
    createContext?: TaskCreateReadinessContext,
    mutation?: { callerSessionId?: string },
  ): Promise<ReadyResult> => {
    const trace: ReadinessTrace = { step: undefined, durationsMs: {} };
    const pastDeadline = (): boolean =>
      createContext !== undefined &&
      Date.now() >= createContext.preClaimDeadlineMs;
    const run = async (): Promise<ReadyResult> => {
      const workspaceRoot = deps.getWorkspaceRoot();
      if (!workspaceRoot) {
        return { ok: false, error: 'No workspace is open.' };
      }
      if (worktreePath === undefined && mutation && deps.getSessionWorktree) {
        const guard = await timedStep(trace, 'realpath', () =>
          checkDefaultRootGuard(workspaceRoot, mutation.callerSessionId),
        );
        if (!guard.allow) {
          return {
            ok: false,
            code: guard.code,
            error: guard.error,
          };
        }
      }
      let root = workspaceRoot;
      if (worktreePath !== undefined) {
        try {
          const canonical = async (value: string): Promise<string> => {
            if (createContext && pastDeadline()) {
              throw readinessTimeout(createContext, trace.step);
            }
            return canonicalPath(value);
          };
          const [requested, canonicalRoot] = await timedStep(
            trace,
            'realpath',
            async () => [
              await canonical(worktreePath),
              await canonical(workspaceRoot),
            ],
          );
          if (requested !== canonicalRoot) {
            const remaining = createContext
              ? createContext.preClaimDeadlineMs - Date.now()
              : WORKTREE_GIT_TIMEOUT_MS;
            if (remaining <= 0) {
              if (createContext) {
                throw readinessTimeout(createContext, 'gitWorktreeList');
              }
            }
            // Unset `priority` keeps this on the interactive lane of the git
            // gate, which always holds a slot background work cannot take.
            const result = await timedStep(trace, 'gitWorktreeList', () =>
              execGit(['worktree', 'list', '--porcelain', '-z'], workspaceRoot, {
                timeoutMs: Math.max(
                  1,
                  Math.min(WORKTREE_GIT_TIMEOUT_MS, remaining),
                ),
                queueDeadline: createContext?.preClaimDeadlineMs,
              }),
            );
            if (result.exitCode !== 0) {
              return {
                ok: false,
                error:
                  'Cannot validate worktreePath: git worktree list failed.',
              };
            }
            const registered = await timedStep(
              trace,
              'worktreeRealpath',
              async () => {
                for (const entry of parseWorktreeList(result.stdout)) {
                  const candidate = await canonical(entry.path).catch(
                    (error: unknown) => {
                      if (isReadinessTimeout(error)) throw error;
                      return undefined;
                    },
                  );
                  if (candidate === requested) return true;
                }
                return false;
              },
            );
            if (!registered) {
              return {
                ok: false,
                error:
                  'worktreePath must be the workspace root or a registered git worktree of this repository.',
              };
            }
          }
          root = worktreePath;
        } catch (error: unknown) {
          if (isReadinessTimeout(error)) throw error;
          if (
            createContext && error instanceof Error && 'code' in error &&
            (error.code === 'GIT_TIMEOUT' || error.code === 'GIT_QUEUE_DEADLINE')
          ) {
            throw readinessTimeout(createContext, 'gitWorktreeList');
          }
          return { ok: false, error: `Invalid worktreePath: ${failure(error)}` };
        }
      }
      if (createContext && pastDeadline()) {
        throw readinessTimeout(createContext, trace.step);
      }
      const index = deps.getIndex();
      if (index && !createContext) {
        try {
          await index.ensureStarted(root);
        } catch {
          // degradation-audit: optional-capability - a cold index is not a
          // reason to refuse a write; the file is the source of truth and the
          // writer notifies the index itself.
        }
      }
      return { ok: true, root, writer: deps.getWriter(), index };
    };

    if (!createContext) return run();
    const started = Date.now();
    logReadinessPhase(createContext, 'start', started);
    try {
      const result = await withinReadinessDeadline(createContext, trace, run);
      if (result.ok && result.index) {
        // Launch the optional index start and go straight to the writer: the
        // rest of the pre-claim budget belongs to the writer's required work.
        startIndexInBackground(result.index, result.root, (error) => {
          try {
            deps.logger?.info?.('[tasks] task create index start failed', {
              requestId: createContext.requestId,
              error: error instanceof Error ? error.message : String(error),
            });
          } catch {
            // Diagnostic only; a failing logger must not surface as an
            // unhandled rejection of the background start.
          }
        });
        trace.indexStart = 'pending';
      }
      logReadinessPhase(
        createContext,
        'end',
        started,
        result.ok ? 'ok' : 'error',
        trace,
      );
      return result;
    } catch (error: unknown) {
      const timedOut = isReadinessTimeout(error);
      logReadinessPhase(
        createContext,
        'end',
        started,
        timedOut ? 'timeout' : 'error',
        trace,
      );
      if (timedOut) {
        return {
          ok: false,
          error: failure(error),
          code: 'TASK_CREATE_TIMEOUT',
          phase: readinessPhaseOf(error),
          deadlineMs: createContext.preClaimDeadlineMs,
          outcome: 'no-claim',
        };
      }
      return { ok: false, error: failure(error) };
    }
  };

  const failure = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  /**
   * The optional `endHook` block for `get`, as a spreadable fragment: the key
   * is present (possibly `null`) only when a reader answered.
   */
  const readEndHook = (
    root: string,
    taskId: string,
  ): { endHook?: TaskEndRunRecord | null } => {
    const reader = deps.getEndHookReader?.();
    if (!reader) return {};
    try {
      return { endHook: reader.latestForTask(root, taskId) };
    } catch {
      // degradation-audit: optional-capability - the end-hook block is an
      // enrichment of `ptah_task_get`; a failing reader omits the field and
      // the task read still succeeds (TASK_2026_886 Component 11).
      return {};
    }
  };

  return {
    ...buildTaskCloseOutNamespace(deps),
    async create(
      args: unknown,
      callerSessionId?: string,
    ): Promise<TaskMutationResult> {
      const parsed = TaskCreateArgsSchema.safeParse(args ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          error: formatZodError(parsed.error),
          code: 'INVALID_ARGS',
        };
      }
      const requestId =
        parsed.data.requestId ?? `req_${randomBytes(16).toString('hex')}`;
      const now = Date.now();
      const preClaimDeadlineMs = now + TASK_CREATE_PRE_CLAIM_BUDGET_MS;
      const responseDeadlineMs = now + TASK_CREATE_RESPONSE_BUDGET_MS;
      const context = await ready(
        parsed.data.worktreePath,
        { requestId, preClaimDeadlineMs },
        { callerSessionId },
      );
      if (!context.ok) {
        return {
          ok: false,
          error: context.error,
          code: context.code,
          requestId,
          phase: context.phase,
          deadlineMs: context.deadlineMs,
          outcome: context.outcome === 'no-claim' && parsed.data.requestId !== undefined
            ? 'unknown'
            : context.outcome,
        };
      }
      if (!context.writer) {
        return {
          ok: false,
          error: 'Task specs are not available on this runtime.',
          requestId,
        };
      }
      try {
        const {
          worktreePath: _worktreePath,
          requestId: _requestId,
          ...input
        } = parsed.data;
        const result = await context.writer.create(context.root, input, {
          requestId,
          preClaimDeadlineMs,
          responseDeadlineMs,
        });
        if (!result.success) {
          return {
            ok: false,
            error: result.error.message,
            code: result.error.code,
            requestId: result.requestId ?? requestId,
            phase: result.error.phase,
            deadlineMs: result.error.deadlineMs,
            outcome: result.error.outcome,
          };
        }
        if (callerSessionId) {
          try {
            void Promise.resolve(
              deps.onTaskCreated?.({
                sessionId: callerSessionId,
                workspaceRoot: context.root,
                taskId: result.task.id,
                worktreePath: parsed.data.worktreePath,
              }),
            ).catch((error: unknown) => {
              // degradation-audit: reported - linking can fail after task creation commits.
              deps.logger?.debug?.('[tasks] Task creation hook rejected', error);
            });
          } catch {
            // degradation-audit: optional-capability - session linking is an
            // enrichment of a committed task creation; a failing hook must
            // not turn this already-successful create into an error
            // (TASK_2026_2415).
          }
        }
        return {
          ok: true,
          task: result.task,
          requestId: result.requestId ?? requestId,
          note:
            `Folder created with a metadata-only carrier. Write the background, ` +
            `plan and discussion to ${CONTEXT_FILE} in the same folder — never ` +
            `into the carrier.` +
            (result.indexPending
              ? ' The task may take a moment to appear in ptah_task_list. Reuse the returned task id or retry with the same requestId.'
              : ''),
          ...(result.indexPending ? { indexPending: true as const } : {}),
        };
      } catch (error: unknown) {
        return { ok: false, error: failure(error), requestId };
      }
    },

    async update(args: unknown, callerSessionId?: string): Promise<TaskMutationResult> {
      const parsed = TaskUpdateArgsSchema.safeParse(args ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          error: formatZodError(parsed.error),
          code: 'INVALID_ARGS',
        };
      }
      const context = await ready(parsed.data.worktreePath, undefined, {
        callerSessionId,
      });
      if (!context.ok) {
        return {
          ok: false,
          error: context.error,
          ...(context.code ? { code: context.code } : {}),
        };
      }
      if (!context.writer) {
        return {
          ok: false,
          error: 'Task specs are not available on this runtime.',
        };
      }
      const { taskId, worktreePath: _worktreePath, ...patch } = parsed.data;
      try {
        const result = await context.writer.updateMetadata(
          context.root,
          taskId,
          patch,
        );
        if (!result.success) {
          // TASK_CONFLICT arrives here when somebody else changed the carrier
          // between our read and our write. It is RETRYABLE and the message
          // says so — the agent should re-read rather than force the write.
          return {
            ok: false,
            error: result.error.message,
            code: result.error.code,
          };
        }
        const { previousStatus: from, committedStatus: to } = result;
        if (callerSessionId && (from === 'backlog' || from === 'blocked') && to === 'in_progress') {
          deps.onStatusTransition?.({ sessionId: callerSessionId, workspaceRoot: context.root, taskId, from, to });
        }
        return { ok: true, task: result.task };
      } catch (error: unknown) {
        return { ok: false, error: failure(error) };
      }
    },

    async get(args: unknown): Promise<TaskGetResult> {
      const parsed = TaskGetArgsSchema.safeParse(args ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          error: formatZodError(parsed.error),
          code: 'INVALID_ARGS',
        };
      }
      const context = await ready(parsed.data.worktreePath);
      if (!context.ok) return { ok: false, error: context.error };
      if (!context.index) {
        return {
          ok: false,
          error: 'Task specs are not available on this runtime.',
        };
      }
      try {
        const task = await context.index.getDetail(
          context.root,
          parsed.data.taskId,
        );
        if (!task) {
          return {
            ok: false,
            code: 'TASK_NOT_FOUND',
            error: `No task '${parsed.data.taskId}'. It may have no carrier — run the spec doctor to see skipped folders.`,
          };
        }
        // The derived block is computed from the SAME `buildTaskGraph` the
        // board runs, so an agent and a human reading the same workspace never
        // see two different answers about who blocks whom.
        const { tasks } = await context.index.list(context.root);
        return {
          ok: true,
          task,
          derived: deriveFor(tasks, parsed.data.taskId),
          ...readEndHook(context.root, parsed.data.taskId),
        };
      } catch (error: unknown) {
        return { ok: false, error: failure(error) };
      }
    },

    async list(
      args?: unknown,
      options?: TaskListOptions,
    ): Promise<TaskListResult> {
      const parsed = TaskListArgsSchema.safeParse(args ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          error: formatZodError(parsed.error),
          code: 'INVALID_ARGS',
        };
      }
      const { status, type, showArchived, limit, cursor, fields } = parsed.data;
      // Decoded before any index work: a malformed cursor is refused outright,
      // never silently treated as "start at the first page".
      const after = cursor === undefined ? undefined : decodeListCursor(cursor);
      if (after === null) {
        return {
          ok: false,
          code: 'INVALID_CURSOR',
          error: INVALID_CURSOR_MESSAGE,
        };
      }
      const context = await ready(parsed.data.worktreePath);
      if (!context.ok) return { ok: false, error: context.error };
      if (!context.index) {
        return {
          ok: false,
          error: 'Task specs are not available on this runtime.',
        };
      }
      try {
        // ONE unfiltered read: cursor identity is checked against every task,
        // so a status/type change never invalidates a cursor, and the page is
        // filtered from the same snapshot with the shared predicate the store
        // itself runs (`mergeStatusTypeFacets` + `filterTasks`).
        const result = await context.index.list(context.root);
        const all: KeyedTask[] = result.tasks
          .map((task) => ({
            key: { at: instantOf(task.created), id: task.id },
            task,
          }))
          .sort((a, b) => compareListKeys(a.key, b.key));
        // Preserve full agent inventory semantics: include archived tasks
        // unless the caller explicitly asks for `showArchived: false`
        // (the UI board default stays `false`).
        const spec = mergeStatusTypeFacets(
          { ...EMPTY_TASK_FILTER, showArchived: showArchived ?? true },
          status,
          type,
        );
        const matching = new Set(
          spec === null ? [] : filterTasks(result.tasks, spec).map((t) => t.id),
        );
        const ordered = all.filter((row) => matching.has(row.key.id));
        let remaining = ordered;
        if (after !== undefined) {
          const cursorKey = resolveAnchor(all, after);
          if (cursorKey === null) {
            return {
              ok: false,
              code: 'INVALID_CURSOR',
              error: INVALID_CURSOR_MESSAGE,
            };
          }
          remaining = ordered.filter(
            (row) => compareListKeys(row.key, cursorKey) > 0,
          );
        }

        const render = (
          count: number,
          oversized = false,
        ): Extract<TaskListResult, { ok: true }> => {
          const rows = remaining.slice(0, count);
          const last = rows[rows.length - 1];
          const common: TaskListPageCommon = {
            ok: true,
            count: rows.length,
            total: ordered.length,
            ...(remaining.length > count && last !== undefined
              ? { nextCursor: encodeListCursor(all, last.key) }
              : {}),
            ...(oversized ? { note: OVERSIZED_ROW_NOTE } : {}),
            excludedCount: result.excludedCount,
            specsDirExists: result.specsDirExists,
          };
          if (oversized && last !== undefined) {
            // The row alone is over the budget: a fixed-size stub, so paging
            // still advances past it.
            const stub: TaskListOversizedRow = {
              id: last.key.id,
              oversized: true,
            };
            return { ...common, fields, tasks: [stub] };
          }
          const tasks = rows.map((row) => row.task);
          return fields === 'full'
            ? { ...common, fields, tasks }
            : { ...common, fields, tasks: tasks.map(toSummaryRow) };
        };

        const upTo = Math.min(limit, remaining.length);
        const fits = options?.fits;
        if (fits === undefined || fits(JSON.stringify(render(upTo)))) {
          return render(upTo);
        }
        // Only as many WHOLE rows as the budget step will pass unchanged, so
        // it never cuts inside a row while `nextCursor` points past it.
        const kept = largestFitting(upTo - 1, (count) =>
          fits(JSON.stringify(render(count))),
        );
        return kept > 0 ? render(kept) : render(1, true);
      } catch (error: unknown) {
        return { ok: false, error: failure(error) };
      }
    },

    async check(args?: unknown): Promise<TaskCheckResult> {
      const parsed = z.object({ worktreePath: worktreePathSchema.optional() }).safeParse(args ?? {});
      if (!parsed.success) return { ok: false, error: formatZodError(parsed.error) };
      const context = await ready(parsed.data.worktreePath);
      if (!context.ok) return { ok: false, error: context.error };
      if (!context.index) {
        return {
          ok: false,
          error: 'Task specs are not available on this runtime.',
        };
      }
      try {
        const result = await context.index.list(context.root);
        const invalid = result.tasks
          .filter((task) => task.validationIssues.length > 0)
          .map((task) => ({
            taskId: task.id,
            issues: task.validationIssues.map((issue) => ({
              field: issue.field,
              code: issue.code,
              message: issue.message,
            })),
          }));
        return {
          ok: true,
          // Decided on the FULL lists, before either is capped.
          healthy: invalid.length === 0 && result.excluded.length === 0,
          taskCount: result.tasks.length,
          excluded: result.excluded.slice(0, TASK_CHECK_ENTRY_CAP),
          excludedTotal: result.excluded.length,
          invalid: invalid.slice(0, TASK_CHECK_ENTRY_CAP),
          invalidTotal: invalid.length,
          specsDirExists: result.specsDirExists,
        };
      } catch (error: unknown) {
        return { ok: false, error: failure(error) };
      }
    },
  };
}
