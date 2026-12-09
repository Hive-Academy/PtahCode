import { inject, injectable } from 'tsyringe';
import { randomBytes } from 'node:crypto';
import * as path from 'path';
import {
  PLATFORM_TOKENS,
  FileType,
  createEvent,
  type IEvent,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  CARRIER_FILE,
  isSingleTaskPathSegment,
  renderTaskMd,
  type TaskEstimate,
  type TaskSpecSummary,
  type TaskStatus,
  type TaskType,
} from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { allocateTaskId } from './id-allocator';
import { randomIdSuffix } from './id-suffix';
import { parseTaskFile } from './task-frontmatter';
import { updateFrontmatter, type TaskFrontmatter } from './task-frontmatter';
import {
  TASK_INDEX_NOTIFIER_TOKEN,
  type ITaskIndexNotifier,
} from './task-index.port';
import {
  TASK_FOLDER_VISIBILITY_TOKEN,
  type ITaskFolderVisibility,
} from './task-folder-visibility.port';

export interface CreateTaskInput {
  title: string;
  type: TaskType;
  /**
   * Status to open the task in. Omitted means `backlog` — `renderTaskMd`
   * defaults it, so a create that leaves this out produces a carrier
   * byte-identical to one written before the field existed.
   */
  status?: TaskStatus;
  description?: string;
  dependsOn?: string[];
  executor?: string;
  /**
   * Optional metadata written at creation time (TASK_2026_181).
   *
   * Every one of these is OMITTED-WHEN-EMPTY by `renderTaskMd`, so a create
   * that supplies none of them produces a carrier byte-identical to the one
   * this writer produced before the fields existed.
   */
  labels?: readonly string[];
  estimate?: TaskEstimate;
  parent?: string;
  duplicates?: readonly string[];
  relatesTo?: readonly string[];
}

export interface CreateTaskOptions {
  /** Caller-supplied identity. A retry with this identity joins this operation. */
  readonly requestId: string;
  /** Absolute wall-clock deadline for every wait before the exclusive claim. */
  readonly preClaimDeadlineMs: number;
  /** Absolute wall-clock deadline for the caller response, not the write. */
  readonly responseDeadlineMs: number;
}

export type CreateTaskResult =
  | {
      success: true;
      task: TaskSpecSummary;
      requestId: string;
      /** The index has yet to confirm this carrier is visible in listings. */
      indexPending?: true;
    }
  | {
      success: false;
      requestId: string;
      error: {
        code:
          | 'TASK_FOLDER_EXISTS'
          | 'WRITE_FAILED'
          | 'INVALID_PARAMS'
          | 'ID_ALLOCATION_EXHAUSTED'
          | 'TASK_CREATE_TIMEOUT'
          | 'TASK_CREATE_OUTCOME_UNKNOWN';
        message: string;
        requestId?: string;
        phase?: string;
        deadlineMs?: number;
        outcome?: 'no-claim' | 'unknown';
      };
    };

/** Input for {@link TaskWriterService.adoptFolder}. */
export interface AdoptFolderInput {
  title: string;
  type: TaskType;
  /** Status to record. The doctor infers this from the folder's artifacts. */
  status: TaskSpecSummary['status'];
  description?: string;
  dependsOn?: string[];
  executor?: string;
  /** Emits `status_inferred: true`. The doctor always sets it. */
  statusInferred?: boolean;
}

export type AdoptFolderResult =
  | { success: true; task: TaskSpecSummary }
  | {
      success: false;
      error: {
        /**
         * `CARRIER_EXISTS` is the load-bearing one: adoption must ABORT when
         * the folder already has a `task.md`. It must never fall through to
         * allocating a fresh id, because that would leave the workspace with
         * two folders claiming one task.
         */
        code:
          | 'FOLDER_NOT_FOUND'
          | 'CARRIER_EXISTS'
          | 'WRITE_FAILED'
          | 'INVALID_PARAMS';
        message: string;
      };
    };

/**
 * Payload of {@link TaskWriterService.onDidSettleWrites}: every carrier write
 * that was in flight for `workspaceRoot` has finished, index notification
 * included. `workspaceRoot` is normalised with `normalizeWorkspaceRoot`, the
 * same key `TaskIndexService` uses for its change events.
 */
/**
 * Per-call options for writes a bulk caller makes into a root that must stay
 * out of the task index (the hygiene worktree of a doctor batch).
 */
export interface CarrierWriteOptions {
  /**
   * `false` skips the index notification for this write. The carrier is still
   * written and round-trip validated; the caller owns any later notify. The
   * hygiene batch uses it so its throwaway worktree root never starts an index,
   * a watcher or a transition detector pass.
   */
  notify?: boolean;
}

export type ReplaceCarrierResult =
  | { success: true; task: TaskSpecSummary }
  | {
      success: false;
      error: {
        code:
          | 'INVALID_PARAMS'
          | 'TASK_NOT_FOUND'
          | 'TASK_CONFLICT'
          | 'INVALID_CARRIER'
          | 'WRITE_FAILED';
        message: string;
      };
    };

export interface TaskWritesSettledEvent {
  workspaceRoot: string;
}

/**
 * Bound on the allocate → claim retry loop (risk R6).
 *
 * Each attempt re-scans the folders on disk, so a lost race converges: the
 * winner's folder is visible to the next allocation and pushes it past the
 * collision. The bound exists for the pathological case where the scan is stale
 * (a network share, an aggressive FS cache) and the loop would otherwise spin.
 */
const MAX_CREATE_ATTEMPTS = 5;

const CREATE_PRE_CLAIM_BUDGET_MS = 10_000;
const CREATE_RESPONSE_BUDGET_MS = 15_000;
const CREATE_OPERATION_RETENTION_MS = 10 * 60_000;
const MAX_CREATE_OPERATIONS = 128;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/**
 * How long a create's result waits for the index notification after the
 * carrier is on disk. A warm index answers well inside this; a cold one (the
 * first start of a new worktree root measured 30-40 s) must not turn a
 * written task into a timed-out create. The notification keeps running and
 * the write stays in flight (`hasWriteInFlight`) until it finishes.
 */
const CREATE_NOTIFY_WAIT_MS = 2_000;

type CarrierWriteResult =
  | { success: true; task: TaskSpecSummary }
  | {
      success: false;
      error: { code: 'WRITE_FAILED'; message: string };
    };

interface CreateContext extends CreateTaskOptions {
  phase: string;
  claimPossible: boolean;
  /** The post-write index notification, once the carrier is written. */
  notification?: Promise<boolean>;
  /** Validated carrier result available while the index notification runs. */
  writtenResult?: Extract<CreateTaskResult, { success: true }>;
}

interface CreateOperation {
  readonly fingerprint: string;
  readonly context: CreateContext;
  readonly promise: Promise<CreateTaskResult>;
  result?: CreateTaskResult;
  settledAt?: number;
}

function generatedRequestId(): string {
  return `req_${randomBytes(16).toString('hex')}`;
}

function createInputFingerprint(input: CreateTaskInput): string {
  return JSON.stringify({
    title: input.title,
    type: input.type,
    status: input.status ?? null,
    description: input.description ?? null,
    dependsOn: input.dependsOn ?? null,
    executor: input.executor ?? null,
    labels: input.labels ?? null,
    estimate: input.estimate ?? null,
    parent: input.parent ?? null,
    duplicates: input.duplicates ?? null,
    relatesTo: input.relatesTo ?? null,
  });
}

function createTimeout(
  context: CreateContext,
  phase: string,
  deadlineMs = context.preClaimDeadlineMs,
): Error {
  const error = new Error(
    `Task create timed out during ${phase}; no task folder was claimed.`,
  );
  error.name = 'TASK_CREATE_TIMEOUT';
  Object.assign(error, {
    code: 'TASK_CREATE_TIMEOUT',
    phase,
    deadlineMs,
    outcome: 'no-claim',
  });
  return error;
}

function isCreateTimeout(error: unknown): error is Error & {
  code: 'TASK_CREATE_TIMEOUT';
  phase: string;
  deadlineMs: number;
  outcome: 'no-claim';
} {
  return (
    error instanceof Error &&
    (error as Error & { code?: string }).code === 'TASK_CREATE_TIMEOUT'
  );
}

async function withinCreateDeadline<T>(
  context: CreateContext,
  phase: string,
  wait: () => Promise<T>,
): Promise<T> {
  const remaining = context.preClaimDeadlineMs - Date.now();
  if (remaining <= 0) throw createTimeout(context, phase);
  const pending = wait();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(createTimeout(context, phase)), remaining);
    timer.unref?.();
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Multiset equality over two label arrays, ignoring order.
 *
 * Sorted COPIES: sorting either argument in place would mutate the parser's
 * `TaskSpecSummary` or the caller's own array as a side effect of a comparison.
 */
function sameLabelMultiset(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

/** True for the `EEXIST` rejection `createDirectoryExclusive` promises. */
function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'EEXIST'
  );
}

/** True for an `ENOENT` error from the filesystem provider. */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/** Platform-appropriate comparison key for a resolved filesystem path. */
function canonicalKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when `child` is strictly inside `parent` after canonical resolution. */
function isStrictlyInside(parent: string, child: string): boolean {
  const relative = path.relative(canonicalKey(parent), canonicalKey(child));
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export type UpdateStatusResult =
  | TaskMutationSuccess
  | {
      success: false;
      error: {
        /**
         * `TASK_CONFLICT` (TASK_2026_179, step 4): the carrier changed on disk
         * between our read and our write. We REFUSE the write rather than
         * clobber the other writer — `.ptah/**` is gitignored, so a clobbered
         * status has no undo. The caller should re-read and retry.
         */
        code:
          'TASK_NOT_FOUND' | 'TASK_EXCLUDED' | 'WRITE_FAILED' | 'TASK_CONFLICT';
        message: string;
      };
    };

/**
 * Input for {@link TaskWriterService.updateMetadata}.
 *
 * EVERY field is a full replacement, never a merge — see the method doc for
 * why the writer refuses to do read-modify-write on a caller's behalf.
 */
export interface UpdateMetadataInput {
  status?: TaskStatus;
  /** Full replacement. `[]` REMOVES the key. */
  labels?: readonly string[];
  /** `null` REMOVES the key. */
  estimate?: TaskEstimate | null;
  /** `null` REMOVES the key. */
  parent?: string | null;
  /** Full replacement. `[]` REMOVES the key. */
  duplicates?: readonly string[];
  /** Full replacement. `[]` REMOVES the key. */
  relatesTo?: readonly string[];
  /** Full replacement. `[]` is WRITTEN as `[]` — the documented exception. */
  dependsOn?: readonly string[];
}

export type UpdateMetadataResult =
  | TaskMutationSuccess
  | {
      success: false;
      error: {
        /**
         * `INVALID_PARAMS` is this union's only addition over
         * {@link UpdateStatusResult}: a patch that asks for nothing, or a
         * `taskId`/`parent` that is a path rather than a folder name. Callers
         * Zod-validate upstream, so it is a backstop — `updateStatus` folds it
         * onto `WRITE_FAILED` rather than widen its own wire union for a case
         * that cannot reach it.
         */
        code:
          | 'TASK_NOT_FOUND'
          | 'TASK_EXCLUDED'
          | 'WRITE_FAILED'
          | 'TASK_CONFLICT'
          | 'INVALID_PARAMS';
        message: string;
      };
    };

interface TaskMutationSuccess {
  success: true;
  task: TaskSpecSummary;
  previousStatus: TaskStatus;
  committedStatus: TaskStatus;
}

const carrierMutations = new Map<string, Promise<void>>();

/**
 * Writes `task.md` carriers (R1.4/R1.5/R4.6/R6.3).
 *
 *  - `create`: id-alloc → existence guard → leaf mkdir → write full valid
 *    frontmatter → round-trip parse with zero issues before returning. Never
 *    overwrites: an existing target folder/carrier yields `TASK_FOLDER_EXISTS`.
 *  - `updateStatus`: read raw → byte-preserving `updateFrontmatter` →
 *    PRE-WRITE RE-READ → write → reparse. The file mutation is ALWAYS the first
 *    step (R3.5 write-order), then the narrow index notifier reparses that one
 *    folder.
 *
 * The carrier BODY is rendered by the shared contract module
 * (`renderTaskMd` in `@ptah-extension/shared`) so the Tasks board, the CLI and
 * this writer all agree on one carrier shape. Note the asymmetry, which is
 * deliberate: the WRITE path uses the contract module's dependency-free YAML
 * emitter (it must stay importable from the frontend), while the READ path
 * still goes through `gray-matter` inside `parseTaskFile` / `updateFrontmatter`.
 * Every `create` round-trips its own output through `parseTaskFile` before
 * returning, which is what keeps the two halves honest.
 */
@injectable()
export class TaskWriterService {
  /**
   * In-flight writer calls per normalised workspace root. An entry exists only
   * while its count is above zero, so the map never outgrows the set of roots
   * being written right now.
   */
  private readonly writesInFlight = new Map<string, number>();
  /** Settled retries are retained briefly; in-flight retries join one promise. */
  private readonly createOperations = new Map<string, CreateOperation>();
  private readonly _onDidSettleWrites: IEvent<TaskWritesSettledEvent>;
  private readonly fireSettled: (e: TaskWritesSettledEvent) => void;

  constructor(
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
    @inject(TASK_INDEX_NOTIFIER_TOKEN)
    private readonly indexNotifier: ITaskIndexNotifier,
    @inject(TASK_FOLDER_VISIBILITY_TOKEN)
    private readonly visibility: ITaskFolderVisibility,
  ) {
    const [event, fire] = createEvent<TaskWritesSettledEvent>();
    this.fireSettled = fire;
    // Each listener is wrapped where it subscribes, so one that throws is
    // logged and skipped: it cannot stop the listeners after it, and it cannot
    // turn a finished write into a rejected one (the settle fires from the
    // writer's own `finally`).
    this._onDidSettleWrites = (listener) =>
      event((settled) => {
        try {
          listener(settled);
        } catch (error: unknown) {
          this.logger.warn('[task-specs] write-settle listener failed', {
            workspaceRoot: settled.workspaceRoot,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
  }

  /**
   * Fires once a root's in-flight writes (`create`, `adoptFolder`,
   * `updateMetadata` and so `updateStatus`) have all finished, after their
   * index notification. Fired synchronously when the count returns to zero;
   * overlapping writes on one root produce one fire, after the last of them.
   */
  get onDidSettleWrites(): IEvent<TaskWritesSettledEvent> {
    return this._onDidSettleWrites;
  }

  /** True while any writer call for `workspaceRoot` has not finished yet. */
  hasWriteInFlight(workspaceRoot: string): boolean {
    return this.writesInFlight.has(normalizeWorkspaceRoot(workspaceRoot));
  }

  /**
   * Count `write` as in flight for `root` (already normalised) until it
   * settles, success or failure. The decrement sits in `finally`, so a write
   * or a notifier that throws can never leave the root marked busy. The
   * result and any rejection pass through unchanged.
   */
  private async trackWrite<T>(
    root: string,
    write: () => Promise<T>,
  ): Promise<T> {
    this.writesInFlight.set(root, (this.writesInFlight.get(root) ?? 0) + 1);
    try {
      return await write();
    } finally {
      const remaining = (this.writesInFlight.get(root) ?? 1) - 1;
      if (remaining > 0) {
        this.writesInFlight.set(root, remaining);
      } else {
        this.writesInFlight.delete(root);
        this.fireSettled({ workspaceRoot: root });
      }
    }
  }

  async create(
    workspaceRoot: string,
    input: CreateTaskInput,
    options?: CreateTaskOptions,
  ): Promise<CreateTaskResult> {
    const requestId = options?.requestId ?? generatedRequestId();
    if (!input.title || input.title.trim().length === 0) {
      return {
        success: false,
        requestId,
        error: { code: 'INVALID_PARAMS', message: 'title is required.' },
      };
    }
    if (!REQUEST_ID_PATTERN.test(requestId)) {
      return {
        success: false,
        requestId,
        error: { code: 'INVALID_PARAMS', message: 'requestId is invalid.' },
      };
    }
    if (
      options &&
      (!Number.isFinite(options.preClaimDeadlineMs) ||
        !Number.isFinite(options.responseDeadlineMs) ||
        options.responseDeadlineMs <= options.preClaimDeadlineMs)
    ) {
      return {
        success: false,
        requestId,
        error: { code: 'INVALID_PARAMS', message: 'create deadlines are invalid.' },
      };
    }

    const now = Date.now();
    const context: CreateContext = {
      requestId,
      preClaimDeadlineMs:
        options?.preClaimDeadlineMs ?? now + CREATE_PRE_CLAIM_BUDGET_MS,
      responseDeadlineMs:
        options?.responseDeadlineMs ?? now + CREATE_RESPONSE_BUDGET_MS,
      phase: 'parent',
      claimPossible: false,
    };
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const fingerprint = createInputFingerprint(input);
    const key = `${root}\u0000${requestId}`;
    this.pruneCreateOperations(now);

    const existing = this.createOperations.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return {
          success: false,
          requestId,
          error: {
            code: 'INVALID_PARAMS',
            message: 'requestId was already used with different create input.',
          },
        };
      }
      if (existing.result?.success !== false ||
          existing.result.error.code !== 'TASK_CREATE_TIMEOUT') {
        return this.awaitCreateOperation(existing, context.responseDeadlineMs);
      }
      this.createOperations.delete(key);
    }
    if (this.createOperations.size >= MAX_CREATE_OPERATIONS) {
      return {
        success: false,
        requestId,
        error: {
          code: 'WRITE_FAILED',
          message: 'Task create request capacity reached. Retry later.',
        },
      };
    }

    // The result is published as soon as the create settles, which can be
    // before its index notification finishes (see CREATE_NOTIFY_WAIT_MS); the
    // tracked write ends only after that notification, so the write-settle
    // signal still covers it.
    let publish!: (result: CreateTaskResult) => void;
    const promise = new Promise<CreateTaskResult>((resolve) => {
      publish = resolve;
    });
    const operation: CreateOperation = { context, fingerprint, promise };
    const settle = (result: CreateTaskResult): void => {
      operation.result = result;
      operation.settledAt = Date.now();
      publish(result);
    };
    void this.trackWrite(root, async () => {
      try {
        settle(
          await Promise.resolve().then(() =>
            this.runCreate(root, input, context),
          ),
        );
      } catch (error: unknown) {
        settle(this.createFailure(error, context));
      }
      await context.notification;
    }).catch((error: unknown) => {
      if (!operation.result) {
        settle(context.writtenResult ?? this.createFailure(error, context));
      } else {
        this.logCreateError('[task-specs] tracked create failed', error);
      }
    });
    this.createOperations.set(key, operation);
    return this.awaitCreateOperation(operation, context.responseDeadlineMs);
  }

  private async runCreate(
    root: string,
    input: CreateTaskInput,
    context: CreateContext,
  ): Promise<CreateTaskResult> {
    const specsDir = path.join(root, '.ptah', 'specs');
    try {
      await this.preClaimPhase(context, 'parent', () =>
        this.fs.createDirectory(specsDir),
      );
      const visibility = this.visibility as ITaskFolderVisibility & {
        listBeyondWorkspace(
          workspaceRoot: string,
          options?: {
            requestId: string;
            preClaimDeadlineMs: number;
          },
        ): Promise<readonly string[]>;
      };
      const beyondWorkspace = await this.preClaimPhase(
        context,
        'visibility',
        () =>
          visibility.listBeyondWorkspace(root, {
            requestId: context.requestId,
            preClaimDeadlineMs: context.preClaimDeadlineMs,
          }),
      );
      if (Date.now() >= context.responseDeadlineMs) {
        throw createTimeout(context, 'claim', context.responseDeadlineMs);
      }
      return await this.claimAndCreate(
        root,
        input,
        specsDir,
        beyondWorkspace,
        context,
      );
    } catch (error: unknown) {
      return this.createFailure(error, context);
    }
  }

  private async awaitCreateOperation(
    operation: CreateOperation,
    responseDeadlineMs: number,
  ): Promise<CreateTaskResult> {
    if (operation.result) return operation.result;
    const { context } = operation;
    const onTimeout = () =>
      operation.result ?? context.writtenResult ??
      (context.claimPossible || Date.now() < context.preClaimDeadlineMs
        ? this.unknownCreateOutcome(context, responseDeadlineMs)
        : this.createFailure(createTimeout(context, context.phase), context));
    const remaining = responseDeadlineMs - Date.now();
    if (remaining <= 0) return onTimeout();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<CreateTaskResult>((resolve) => {
      timer = setTimeout(
        () => resolve(onTimeout()),
        remaining,
      );
      timer.unref?.();
    });
    try {
      return await Promise.race([operation.promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private unknownCreateOutcome(
    context: CreateContext,
    deadlineMs: number,
  ): CreateTaskResult {
    return {
      success: false,
      requestId: context.requestId,
      error: {
        code: 'TASK_CREATE_OUTCOME_UNKNOWN',
        message:
          'The task create response deadline expired while the operation was ' +
          'still pending. Retry with the same requestId.',
        requestId: context.requestId,
        phase: context.phase,
        deadlineMs,
        outcome: 'unknown',
      },
    };
  }

  private createFailure(
    error: unknown,
    context: CreateContext,
  ): CreateTaskResult {
    if (isCreateTimeout(error)) {
      return {
        success: false,
        requestId: context.requestId,
        error: {
          code: 'TASK_CREATE_TIMEOUT',
          message: error.message,
          requestId: context.requestId,
          phase: error.phase,
          deadlineMs: error.deadlineMs,
          outcome: 'no-claim',
        },
      };
    }
    this.logCreateError('[task-specs] create failed', error);
    return {
      success: false,
      requestId: context.requestId,
      error: { code: 'WRITE_FAILED', message: 'Failed to write task.md.' },
    };
  }

  private logCreateError(message: string, error: unknown): void {
    try {
      this.logger.error(message, error instanceof Error ? error : new Error(String(error)));
    } catch {
      // Diagnostics must not prevent publishing a create result.
    }
  }

  private pruneCreateOperations(now: number): void {
    for (const [key, operation] of this.createOperations) {
      if (
        operation.settledAt !== undefined &&
        now - operation.settledAt >= CREATE_OPERATION_RETENTION_MS
      ) {
        this.createOperations.delete(key);
      }
    }

  }

  private async preClaimPhase<T>(
    context: CreateContext,
    phase: string,
    wait: () => Promise<T>,
  ): Promise<T> {
    context.phase = phase;
    return this.traceCreatePhase(
      context,
      phase,
      context.preClaimDeadlineMs,
      () => withinCreateDeadline(context, phase, wait),
    );
  }

  private async traceCreatePhase<T>(
    context: CreateContext,
    phase: string,
    deadlineMs: number,
    run: () => Promise<T>,
  ): Promise<T> {
    const started = Date.now();
    this.logCreatePhase(context, phase, 'start', started, deadlineMs);
    try {
      const result = await run();
      this.logCreatePhase(context, phase, 'end', started, deadlineMs, 'ok');
      return result;
    } catch (error: unknown) {
      this.logCreatePhase(
        context,
        phase,
        'end',
        started,
        deadlineMs,
        isCreateTimeout(error) ? 'timeout' : 'error',
      );
      throw error;
    }
  }

  private logCreatePhase(
    context: CreateContext,
    phase: string,
    event: 'start' | 'end',
    started: number,
    deadlineMs: number,
    outcome?: 'ok' | 'timeout' | 'error',
  ): void {
    try {
      const now = Date.now();
      this.logger.info('[task-specs] task create phase', {
        requestId: context.requestId,
        phase,
        event,
        startedAt: new Date(started).toISOString(),
        endedAt: event === 'end' ? new Date(now).toISOString() : undefined,
        durationMs: event === 'end' ? now - started : undefined,
        deadlineMs,
        outcome,
      });
    } catch {
      // Phase tracing is diagnostic and must not change task creation.
    }
  }

  /** `create` past pre-claim preparation; `root` is already normalised. */
  private async claimAndCreate(
    root: string,
    input: CreateTaskInput,
    specsDir: string,
    beyondWorkspace: readonly string[],
    context: CreateContext,
  ): Promise<CreateTaskResult> {
    try {
      let claimedId: string | undefined;
      const contended: string[] = [];
      context.phase = 'claim';
      await this.traceCreatePhase(
        context,
        'claim',
        context.responseDeadlineMs,
        async () => {
          // The exclusive claim and re-scan loop intentionally retain their
          // original compare-and-swap behavior. No caller deadline cancels it.
          for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt++) {
            const localNames = await this.preClaimPhase(
              context,
              'localScan',
              () => this.listFolderNames(specsDir, context),
            );
            const id = allocateTaskId(
              [...localNames, ...beyondWorkspace],
              // A FRESH suffix per attempt. Reusing one would lose the same race
              // twice; a new draw resolves an EEXIST even when the number is
              // unchanged, which is the stale-scan case.
              randomIdSuffix(),
            );
            try {
              if (Date.now() >= context.preClaimDeadlineMs) {
                throw createTimeout(context, 'claim');
              }
              context.phase = 'claim';
              context.claimPossible = true;
              await this.fs.createDirectoryExclusive(path.join(specsDir, id));
              claimedId = id;
              break;
            } catch (error: unknown) {
              if (!isAlreadyExists(error)) throw error;
              context.claimPossible = false;
              contended.push(id);
              this.logger.warn(
                '[task-specs] create lost an id race, re-allocating',
                {
                  id,
                  attempt: attempt + 1,
                },
              );
            }
          }
        },
      );

      if (claimedId === undefined) {
        return {
          success: false,
          requestId: context.requestId,
          error: {
            code: 'ID_ALLOCATION_EXHAUSTED',
            message:
              `Could not claim a task id after ${MAX_CREATE_ATTEMPTS} attempts ` +
              `(contended: ${contended.join(', ')}). Another process is creating ` +
              `tasks concurrently — nothing was written. Try again.`,
          },
        };
      }

      // The folder is ours and provably brand new: an exclusive create cannot
      // succeed onto an existing path, so there is no carrier here to clobber.
      context.phase = 'carrierWrite';
      return await this.traceCreatePhase(
        context,
        'carrierWrite',
        context.responseDeadlineMs,
        () =>
          this.writeCreatedCarrier(
            root,
            claimedId as string,
            context,
            renderTaskMd({
              id: claimedId as string,
              title: input.title,
              type: input.type,
              status: input.status,
              description: input.description,
              dependsOn: input.dependsOn,
              executor: input.executor,
              labels: input.labels,
              estimate: input.estimate,
              parent: input.parent,
              duplicates: input.duplicates,
              relatesTo: input.relatesTo,
            }),
          ),
      );
    } catch (error: unknown) {
      return this.createFailure(error, context);
    }
  }

  /**
   * Give an EXISTING, carrier-less folder a `task.md` so the Tasks board can
   * see it. The folder name is, and stays, the canonical id.
   *
   * This is deliberately a separate method from `create` rather than a flag on
   * it. `create` allocates an id; `adoptFolder` must NEVER do that. If adoption
   * fell back to `allocateTaskId` on any failure path it would mint a second
   * folder for a task that already exists on disk — which is precisely the
   * class of bug this whole task set exists to remove. There is therefore no
   * code path from here into the allocator.
   *
   * Aborts with `CARRIER_EXISTS` when a carrier is already present. It never
   * overwrites one: `.ptah/**` is gitignored, so an overwrite has no undo.
   */
  async adoptFolder(
    workspaceRoot: string,
    folderName: string,
    input: AdoptFolderInput,
    options: CarrierWriteOptions = {},
  ): Promise<AdoptFolderResult> {
    if (!folderName || folderName.trim().length === 0) {
      return {
        success: false,
        error: { code: 'INVALID_PARAMS', message: 'folderName is required.' },
      };
    }
    if (!input.title || input.title.trim().length === 0) {
      return {
        success: false,
        error: { code: 'INVALID_PARAMS', message: 'title is required.' },
      };
    }

    const root = normalizeWorkspaceRoot(workspaceRoot);
    return this.trackWrite(root, () =>
      this.adoptValidated(root, folderName, input, options.notify !== false),
    );
  }

  /** `adoptFolder` past argument validation; `root` is already normalised. */
  private async adoptValidated(
    root: string,
    folderName: string,
    input: AdoptFolderInput,
    notify: boolean,
  ): Promise<AdoptFolderResult> {
    const folderPath = path.join(root, '.ptah', 'specs', folderName);
    const carrier = path.join(folderPath, CARRIER_FILE);

    try {
      if (!(await this.fs.exists(folderPath))) {
        return {
          success: false,
          error: {
            code: 'FOLDER_NOT_FOUND',
            message: `Folder '${folderName}' does not exist under .ptah/specs.`,
          },
        };
      }

      if (await this.fs.exists(carrier)) {
        return {
          success: false,
          error: {
            code: 'CARRIER_EXISTS',
            message: `Folder '${folderName}' already has a carrier; adoption aborted. Nothing was written and no id was allocated.`,
          },
        };
      }

      return await this.writeCarrier(
        root,
        folderName,
        renderTaskMd({
          id: folderName,
          title: input.title,
          type: input.type,
          status: input.status,
          description: input.description,
          dependsOn: input.dependsOn,
          executor: input.executor,
          statusInferred: input.statusInferred,
        }),
        notify,
      );
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] adoptFolder failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        success: false,
        error: { code: 'WRITE_FAILED', message: 'Failed to write task.md.' },
      };
    }
  }

  /**
   * Write a rendered carrier into an owned folder, round-trip it through
   * `parseTaskFile`, then notify the index (file first — R3.5 write-order).
   *
   * The round-trip is what keeps the dependency-free YAML emitter on the write
   * side honest against `gray-matter` on the read side.
   */
  private async writeCarrier(
    root: string,
    folderName: string,
    content: string,
    notify = true,
  ): Promise<CarrierWriteResult> {
    const written = await this.writeCarrierFile(root, folderName, content);
    if (written.success && notify) await this.notify(root, folderName);
    return written;
  }

  /**
   * Replace a whole carrier with caller-computed bytes (doctor repairs).
   *
   * Same conflict rule as {@link patchCarrier}: the file on disk must still be
   * byte-identical to `expectedRaw`, read again right before the write, or the
   * call refuses with `TASK_CONFLICT` and writes nothing. `nextRaw` must parse
   * as a task first; a repair that would leave the folder excluded is refused
   * as `INVALID_CARRIER` before any byte changes. Writes to one carrier are
   * serialised with the metadata funnel through `carrierMutations`.
   */
  async replaceCarrier(
    workspaceRoot: string,
    folderName: string,
    expectedRaw: string,
    nextRaw: string,
    options: CarrierWriteOptions = {},
  ): Promise<ReplaceCarrierResult> {
    if (!isSingleTaskPathSegment(folderName)) {
      return {
        success: false,
        error: { code: 'INVALID_PARAMS', message: 'folderName must be a single path segment.' },
      };
    }
    const parsed = parseTaskFile(folderName, nextRaw);
    if (parsed.kind !== 'task') {
      return {
        success: false,
        error: {
          code: 'INVALID_CARRIER',
          message: `The replacement task.md for '${folderName}' does not parse (${parsed.excluded.reason}).`,
        },
      };
    }

    const root = normalizeWorkspaceRoot(workspaceRoot);
    return this.trackWrite(root, async () => {
      const contained = await this.resolveContainedCarrier(root, folderName);
      if (!contained.ok) {
        return {
          success: false,
          error: { code: contained.code, message: contained.message },
        };
      }
      const key = contained.lockKey;
      const previous = carrierMutations.get(key) ?? Promise.resolve();
      const operation = previous.then(() =>
        this.replaceCarrierBytes(
          root,
          contained.carrier,
          folderName,
          expectedRaw,
          nextRaw,
          parsed.task,
        ),
      );
      const settled = operation.then(() => undefined, () => undefined);
      carrierMutations.set(key, settled);
      try {
        const result = await operation;
        if (result.success && options.notify !== false) await this.notify(root, folderName);
        return result;
      } finally {
        if (carrierMutations.get(key) === settled) carrierMutations.delete(key);
      }
    });
  }

  private async replaceCarrierBytes(
    root: string,
    expectedCarrier: string,
    folderName: string,
    expectedRaw: string,
    nextRaw: string,
    task: TaskSpecSummary,
  ): Promise<ReplaceCarrierResult> {
    const resolved = await this.resolveContainedCarrier(root, folderName);
    if (!resolved.ok) {
      return {
        success: false,
        error: { code: resolved.code, message: resolved.message },
      };
    }
    if (canonicalKey(resolved.carrier) !== canonicalKey(expectedCarrier)) {
      this.logger.warn('[task-specs] replaceCarrier target changed before read — write refused', {
        folderName,
      });
      return {
        success: false,
        error: {
          code: 'WRITE_FAILED',
          message: `Task '${folderName}' target changed during replacement; nothing was written.`,
        },
      };
    }
    const target = resolved.carrier;
    let current: string;
    try {
      if (!(await this.fs.exists(target))) {
        return {
          success: false,
          error: { code: 'TASK_NOT_FOUND', message: `Task '${folderName}' has no task.md.` },
        };
      }
      current = await this.fs.readFile(target);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] replaceCarrier read failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        success: false,
        error: { code: 'WRITE_FAILED', message: 'Failed to read task.md.' },
      };
    }
    if (current !== expectedRaw) {
      return {
        success: false,
        error: {
          code: 'TASK_CONFLICT',
          message: `task.md for '${folderName}' changed since it was previewed; nothing was written.`,
        },
      };
    }
    const beforeWrite = await this.resolveContainedCarrier(root, folderName);
    if (!beforeWrite.ok) {
      return {
        success: false,
        error: { code: beforeWrite.code, message: beforeWrite.message },
      };
    }
    if (canonicalKey(beforeWrite.carrier) !== canonicalKey(target)) {
      this.logger.warn('[task-specs] replaceCarrier target changed before write — write refused', {
        folderName,
      });
      return {
        success: false,
        error: {
          code: 'WRITE_FAILED',
          message: `Task '${folderName}' target changed during replacement; nothing was written.`,
        },
      };
    }
    try {
      await this.fs.writeFile(target, nextRaw);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] replaceCarrier write failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        success: false,
        error: { code: 'WRITE_FAILED', message: 'Failed to write task.md.' },
      };
    }
    return { success: true, task };
  }

  /**
   * `writeCarrier` for a fresh create: the file is written first (R3.5
   * write-order) and the index notified, but the result waits for that
   * notification at most {@link CREATE_NOTIFY_WAIT_MS}. The notification is
   * kept on `context` so the tracked create write ends only after it.
   */
  private async writeCreatedCarrier(
    root: string,
    folderName: string,
    context: CreateContext,
    content: string,
  ): Promise<CreateTaskResult> {
    const written = await this.writeCarrierFile(root, folderName, content);
    const result = { ...written, requestId: context.requestId };
    if (!result.success) return result;
    const pending = { ...result, indexPending: true as const };
    context.writtenResult = pending;
    const notification = this.notify(root, folderName);
    context.notification = notification;
    if (context.responseDeadlineMs - Date.now() <= CREATE_NOTIFY_WAIT_MS) {
      return pending;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), CREATE_NOTIFY_WAIT_MS);
      timer.unref?.();
    });
    try {
      return (await Promise.race([notification, waited])) ? result : pending;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Write a rendered carrier and round-trip it through `parseTaskFile`. */
  private async writeCarrierFile(
    root: string,
    folderName: string,
    content: string,
  ): Promise<CarrierWriteResult> {
    const carrier = path.join(root, '.ptah', 'specs', folderName, CARRIER_FILE);
    await this.fs.writeFile(carrier, content);

    const parsed = parseTaskFile(folderName, content);
    if (parsed.kind !== 'task' || parsed.task.validationIssues.length > 0) {
      return {
        success: false,
        error: {
          code: 'WRITE_FAILED',
          message: 'Generated task.md failed round-trip validation.',
        },
      };
    }
    return { success: true, task: parsed.task };
  }

  /**
   * Change a task's status.
   *
   * Now a thin delegate over {@link updateMetadata} — status is one metadata
   * field among seven and there is no reason for it to have its own conflict
   * domain. The success result includes the prior and committed carrier
   * status for callers that need to identify a transition.
   */
  async updateStatus(
    workspaceRoot: string,
    taskId: string,
    status: TaskSpecSummary['status'],
  ): Promise<UpdateStatusResult> {
    const result = await this.updateMetadata(workspaceRoot, taskId, { status });
    if (result.success) return result;

    // Destructured so the narrowing below survives: TypeScript does not narrow
    // a union through a property access on a property.
    const { code, message } = result.error;
    if (code === 'INVALID_PARAMS') {
      // UNREACHABLE in practice: the only `INVALID_PARAMS` this path can
      // produce is a non-segment `taskId`, and every caller Zod-validates that
      // upstream. It is mapped rather than propagated because widening
      // `UpdateStatusResult` — and with it the wire union in
      // `rpc-tasks.types.ts` and every consumer's exhaustive switch — for a
      // case that cannot occur costs more than it explains. The message is
      // preserved verbatim, so a caller that somehow provokes it still learns
      // exactly what was wrong.
      return {
        success: false,
        error: { code: 'WRITE_FAILED', message },
      };
    }
    return { success: false, error: { code, message } };
  }

  /**
   * Change any subset of a task's metadata in ONE write, one conflict domain.
   *
   * **Every field is a FULL REPLACEMENT, never a merge.** Adding or removing a
   * single label is arithmetic the caller does against the task it already
   * holds; doing it here would make this a read-modify-write the writer has no
   * way to make atomic, and the pre-write re-read would start conflicting with
   * the caller's own stale snapshot rather than with a genuine third party.
   *
   * `null` (`estimate`, `parent`) and `[]` (`labels`, `duplicates`,
   * `relatesTo`) both mean REMOVE THE KEY. `dependsOn: []` is the documented
   * exception — it is still written as `[]`.
   *
   * ## `opts.expectLabels` — the precondition the re-read cannot express
   *
   * A bulk label ADD is unavoidably a read-modify-write. `labels` is a full
   * replacement, so a caller wanting to add one element must first read the
   * array it is adding to. That read happens in the CALLER, before this method
   * is even entered.
   *
   * The pre-write re-read below does not cover that gap. It compares this
   * call's OWN snapshot (`raw`) against a re-read taken moments later, so it
   * detects a third party who wrote between the WRITER's read and the WRITER's
   * write. It cannot detect one who wrote between the CALLER's read and the
   * writer's read — by then their change is already part of `raw`, both reads
   * agree, and the write lands cleanly. What it discards is silent: the
   * caller's array was computed from a snapshot that predates the other
   * writer's label change, so replacing `labels` wholesale drops it.
   *
   * `expectLabels` closes exactly that window, for exactly that field. The
   * caller states which labels it believed the task carried; this method
   * compares that against the labels it parsed from its own read and REFUSES
   * with `TASK_CONFLICT` when they differ, writing nothing.
   *
   * Deliberately narrow. It is not a general optimistic-concurrency token: it
   * guards the one field whose write shape forces a caller-side read, and it
   * is `undefined` for every pre-existing caller, which therefore behaves
   * exactly as before.
   */
  async updateMetadata(
    workspaceRoot: string,
    taskId: string,
    input: UpdateMetadataInput,
    opts?: { deferNotify?: boolean; expectLabels?: readonly string[] },
  ): Promise<UpdateMetadataResult> {
    // `taskId` is joined onto the spec root two lines into
    // `applyFrontmatterPatch`. Every boundary above this one already rejects a
    // non-segment id, so this is defence in depth rather than the primary
    // guard — but this method is the funnel EVERY carrier write passes
    // through, which makes it the one place worth being certain.
    if (!isSingleTaskPathSegment(taskId)) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: `Task id '${taskId}' must be a single task folder name, not a path.`,
        },
      };
    }

    const patch: Partial<TaskFrontmatter> = {};
    const remove: string[] = [];

    if (input.status !== undefined) patch.status = input.status;

    if (input.estimate !== undefined) {
      if (input.estimate === null) remove.push('estimate');
      else patch.estimate = input.estimate;
    }

    if (input.parent !== undefined) {
      if (input.parent === null) {
        remove.push('parent');
      } else if (!isSingleTaskPathSegment(input.parent)) {
        return {
          success: false,
          error: {
            code: 'INVALID_PARAMS',
            message: `parent '${input.parent}' must be a single task folder name, not a path.`,
          },
        };
      } else {
        patch.parent = input.parent;
      }
    }

    // The three array fields where EMPTY means "the key should stop existing".
    // Expressed as a table rather than three near-identical blocks so the
    // asymmetry with `depends_on` below is visible instead of buried.
    const emptyRemovesKey = [
      ['labels', input.labels],
      ['duplicates', input.duplicates],
      ['relates_to', input.relatesTo],
    ] as const;
    for (const [key, value] of emptyRemovesKey) {
      if (value === undefined) continue;
      if (value.length === 0) remove.push(key);
      else patch[key] = [...value];
    }

    // `depends_on` is the deliberate exception: an empty array is WRITTEN as
    // `[]`. Every carrier on disk already has that line and normalizing it away
    // would rewrite the frontmatter of every task in every workspace to change
    // nothing a reader can see.
    if (input.dependsOn !== undefined) patch.depends_on = [...input.dependsOn];

    if (Object.keys(patch).length === 0 && remove.length === 0) {
      return {
        success: false,
        error: {
          code: 'INVALID_PARAMS',
          message: 'The patch asks for no change; nothing was written.',
        },
      };
    }

    const root = normalizeWorkspaceRoot(workspaceRoot);
    return this.trackWrite(root, () =>
      this.applyFrontmatterPatch(
        root,
        taskId,
        patch,
        remove,
        opts?.deferNotify === true,
        opts?.expectLabels,
      ),
    );
  }

  /**
   * read → parse → patch → PRE-WRITE RE-READ → byte-compare → write → notify.
   *
   * The single carrier-write funnel: `updateStatus` and `updateMetadata` are
   * the only entry points into it, and nothing else in this service mutates an
   * existing carrier. Keeping one implementation is the whole point — a second
   * write path is a second conflict domain, and the two would drift.
   *
   * @param remove frontmatter keys deleted after the patch merge (FR-B5.5).
   * @param deferNotify skip the per-write index notification. Bulk callers set
   *   it so N writes cause ONE rescan and ONE `tasks:changed` broadcast instead
   *   of N of each; they are then responsible for notifying once at the end.
   * @param expectLabels the labels the CALLER believed this task carried when
   *   it computed its patch. `undefined` disables the check entirely (the
   *   pre-existing behaviour). See {@link updateMetadata} for why the pre-write
   *   re-read below cannot substitute for it.
   */
  /**
   * Canonicalize the checkout root, `.ptah/specs`, the task folder, and the
   * carrier path, enforcing that every step resolves strictly inside the
   * admitted checkout's canonical spec root. Returns the resolved carrier path
   * so callers lock, read, and write the exact destination that was verified.
   */
  private async resolveContainedCarrier(
    root: string,
    taskId: string,
  ): Promise<
    | { ok: true; carrier: string; lockKey: string }
    | { ok: false; code: 'TASK_NOT_FOUND' | 'WRITE_FAILED'; message: string }
  > {
    const specsDir = path.join(root, '.ptah', 'specs');
    const folder = path.join(specsDir, taskId);
    const carrier = path.join(folder, CARRIER_FILE);

    const resolveOrFail = async (
      target: string,
    ): Promise<
      | { ok: true; value: string }
      | { ok: false; code: 'TASK_NOT_FOUND' | 'WRITE_FAILED'; message: string }
    > => {
      try {
        return { ok: true, value: await this.fs.realpath(target) };
      } catch (error: unknown) {
        if (isNotFound(error)) {
          return {
            ok: false,
            code: 'TASK_NOT_FOUND',
            message: `Task '${taskId}' not found.`,
          };
        }
        this.logger.error(
          '[task-specs] carrier path resolution failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        return {
          ok: false,
          code: 'WRITE_FAILED',
          message: 'Failed to resolve task.md.',
        };
      }
    };

    const escapeRefusal = (): {
      ok: false;
      code: 'WRITE_FAILED';
      message: string;
    } => {
      this.logger.warn('[task-specs] carrier path escapes checkout — write refused', {
        taskId,
      });
      return {
        ok: false,
        code: 'WRITE_FAILED',
        message: `Task '${taskId}' resolves outside the checkout; write refused.`,
      };
    };

    const canonicalRoot = await resolveOrFail(root);
    if (!canonicalRoot.ok) return canonicalRoot;

    const canonicalSpecsDir = await resolveOrFail(specsDir);
    if (!canonicalSpecsDir.ok) return canonicalSpecsDir;
    if (!isStrictlyInside(canonicalRoot.value, canonicalSpecsDir.value)) {
      return escapeRefusal();
    }

    const canonicalFolder = await resolveOrFail(folder);
    if (!canonicalFolder.ok) return canonicalFolder;
    if (
      !isStrictlyInside(canonicalSpecsDir.value, canonicalFolder.value) ||
      canonicalKey(path.dirname(canonicalFolder.value)) !==
        canonicalKey(canonicalSpecsDir.value)
    ) {
      return escapeRefusal();
    }

    const canonicalCarrier = await resolveOrFail(carrier);
    if (!canonicalCarrier.ok) return canonicalCarrier;
    if (
      !isStrictlyInside(canonicalFolder.value, canonicalCarrier.value) ||
      canonicalKey(path.dirname(canonicalCarrier.value)) !==
        canonicalKey(canonicalFolder.value)
    ) {
      return escapeRefusal();
    }

    return {
      ok: true,
      carrier: canonicalCarrier.value,
      lockKey: canonicalKey(canonicalCarrier.value),
    };
  }

  private async applyFrontmatterPatch(
    root: string,
    taskId: string,
    patch: Partial<TaskFrontmatter>,
    remove: readonly string[],
    deferNotify: boolean,
    expectLabels: readonly string[] | undefined,
  ): Promise<UpdateMetadataResult> {
    const contained = await this.resolveContainedCarrier(root, taskId);
    if (!contained.ok) {
      return {
        success: false,
        error: { code: contained.code, message: contained.message },
      };
    }
    const key = contained.lockKey;
    const previous = carrierMutations.get(key) ?? Promise.resolve();
    const operation = previous.then(() =>
      this.patchCarrier(root, contained.carrier, taskId, patch, remove, expectLabels),
    );
    const settled = operation.then(() => undefined, () => undefined);
    carrierMutations.set(key, settled);
    try {
      const result = await operation;
      if (result.success && !deferNotify) await this.notify(root, taskId);
      return result;
    } finally {
      if (carrierMutations.get(key) === settled) carrierMutations.delete(key);
    }
  }

  private async patchCarrier(
    root: string,
    expectedCarrier: string,
    taskId: string,
    patch: Partial<TaskFrontmatter>,
    remove: readonly string[],
    expectLabels: readonly string[] | undefined,
  ): Promise<UpdateMetadataResult> {
    const resolved = await this.resolveContainedCarrier(root, taskId);
    if (!resolved.ok) {
      return {
        success: false,
        error: { code: resolved.code, message: resolved.message },
      };
    }
    if (canonicalKey(resolved.carrier) !== canonicalKey(expectedCarrier)) {
      this.logger.warn('[task-specs] carrier target changed before read — write refused', {
        taskId,
      });
      return {
        success: false,
        error: {
          code: 'WRITE_FAILED',
          message: `Task '${taskId}' target changed during the update; nothing was written.`,
        },
      };
    }
    const target = resolved.carrier;

    let raw: string;
    try {
      if (!(await this.fs.exists(target))) {
        return {
          success: false,
          error: {
            code: 'TASK_NOT_FOUND',
            message: `Task '${taskId}' not found.`,
          },
        };
      }
      raw = await this.fs.readFile(target);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] carrier read failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        success: false,
        error: { code: 'WRITE_FAILED', message: 'Failed to read task.md.' },
      };
    }

    const parsed = parseTaskFile(taskId, raw);
    if (parsed.kind === 'excluded') {
      return {
        success: false,
        error: {
          code: 'TASK_EXCLUDED',
          message: `Task '${taskId}' has invalid frontmatter and cannot be mutated.`,
        },
      };
    }

    // The caller-side precondition (see `updateMetadata`). Compared against the
    // labels parsed from OUR OWN read, which is the only snapshot that can be
    // shown to predate the write we are about to issue.
    //
    // `parsed.task.labels` is always an array — absent, malformed and empty all
    // collapse to `[]` in the parser — so there is nothing to null-coalesce.
    //
    // Order-insensitive: label order is authored, not meaningful, and a caller
    // that reordered while adding has still discarded nothing. String
    // comparison is EXACT, unlike label MATCHING elsewhere: a third party who
    // recased `Licensing` to `licensing` did change the bytes this caller's
    // full-replacement array would overwrite, and folding that away would be
    // this check declining to notice the one thing it exists to notice.
    if (
      expectLabels !== undefined &&
      !sameLabelMultiset(parsed.task.labels, expectLabels)
    ) {
      this.logger.warn(
        '[task-specs] carrier label precondition failed — write refused',
        {
          taskId,
        },
      );
      return {
        success: false,
        error: {
          code: 'TASK_CONFLICT',
          message: `Task '${taskId}' had its labels changed on disk before the update; nothing was written. Reload and try again.`,
        },
      };
    }

    const nextRaw = updateFrontmatter(
      raw,
      { ...patch, updated: new Date().toISOString() },
      { remove },
    );

    // Pre-write re-read (TASK_2026_179, step 4). `.ptah/**` is gitignored, so a
    // clobbered carrier has no undo — if anything changed the file since our
    // snapshot (an agent's `Edit`, another host, a second board), REFUSE the
    // write and report the conflict instead of silently discarding their
    // change. This is a plain content comparison rather than a hash: it is the
    // collision-free form of the same check, and the file is small.
    //
    // It compares the WHOLE file, deliberately. Narrowing it to the keys this
    // patch touches would let a metadata write silently discard somebody else's
    // body edit, and the conflict-fatigue that costs is accepted, not a defect
    // to tune away.
    //
    // Host mutations of this carrier are serialized through the write.
    // External edits can still land between this read and the write below.
    // Closing that gap requires CAS support in the filesystem port.
    const beforeWrite = await this.resolveContainedCarrier(root, taskId);
    if (!beforeWrite.ok) {
      return {
        success: false,
        error: { code: beforeWrite.code, message: beforeWrite.message },
      };
    }
    if (canonicalKey(beforeWrite.carrier) !== canonicalKey(target)) {
      this.logger.warn('[task-specs] carrier target changed before write — write refused', {
        taskId,
      });
      return {
        success: false,
        error: {
          code: 'WRITE_FAILED',
          message: `Task '${taskId}' target changed during the update; nothing was written.`,
        },
      };
    }

    let current: string;
    try {
      current = await this.fs.readFile(target);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] carrier re-read failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        success: false,
        error: { code: 'WRITE_FAILED', message: 'Failed to read task.md.' },
      };
    }

    if (current !== raw) {
      this.logger.warn('[task-specs] carrier conflict — write refused', {
        taskId,
      });
      return {
        success: false,
        error: {
          code: 'TASK_CONFLICT',
          message: `Task '${taskId}' changed on disk during the update; nothing was written. Reload and try again.`,
        },
      };
    }

    try {
      await this.fs.writeFile(target, nextRaw);
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] carrier write failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        success: false,
        error: { code: 'WRITE_FAILED', message: 'Failed to write task.md.' },
      };
    }

    const reparsed = parseTaskFile(taskId, nextRaw);
    const task = reparsed.kind === 'task' ? reparsed.task : parsed.task;
    return {
      success: true,
      task,
      previousStatus: parsed.task.status,
      committedStatus: task.status,
    };
  }

  private async notify(root: string, folderName: string): Promise<boolean> {
    try {
      // `false` = accepted but not persisted (index store offline): the
      // carrier is written, its index row is not visible yet.
      return (await this.indexNotifier.applyFolderChange(root, folderName)) !== false;
    } catch (error: unknown) {
      // degradation-audit: optional-capability - the carrier file is the
      // source of truth; a failed index notification is logged and reported
      // to the caller as `false` (index visibility pending), never thrown.
      try {
        this.logger.warn('[task-specs] index notify failed', {
          folderName,
          error: error instanceof Error ? error.message : String(error),
        });
      } catch {
        // A failed warning sink must not reject the tracked write.
      }
      return false;
    }
  }

  private async listFolderNames(
    specsDir: string,
    context?: CreateContext,
  ): Promise<string[]> {
    try {
      const present = context
        ? await withinCreateDeadline(context, 'localScan', () =>
            this.fs.exists(specsDir),
          )
        : await this.fs.exists(specsDir);
      if (!present) return [];
      const entries = context
        ? await withinCreateDeadline(context, 'localScan', () =>
            this.fs.readDirectory(specsDir),
          )
        : await this.fs.readDirectory(specsDir);
      return entries
        .filter((e) => e.type === FileType.Directory)
        .map((e) => e.name);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; the id allocator
      // sees no existing folders, and an id that collides fails with EEXIST
      // and is retried with a fresh suffix.
      if (isCreateTimeout(error)) throw error;
      this.logger.warn('[task-specs] specs folder listing failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
