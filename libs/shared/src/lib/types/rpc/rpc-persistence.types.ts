/**
 * Shared types for db:health and db:reset RPC methods.
 *
 * Moved here so the inline registry shape in rpc.types.ts and the export in
 * persistence-rpc.handlers.ts resolve to the same compile-time identity.
 */

export type VecLoadReasonWire =
  | 'ok'
  | 'binary-missing'
  | 'load-failed'
  | 'extensions-disabled'
  | 'no-resolver'
  | 'not-attempted';

export interface VecLoadAttemptErrorWire {
  readonly strategy: string;
  readonly code?: string;
  readonly message: string;
}

export interface VecLoadDiagnosticWire {
  readonly ok: boolean;
  readonly reason: VecLoadReasonWire;
  readonly attemptedPath?: string;
  readonly packageName?: string;
  readonly fsExists?: boolean;
  readonly electronVersion: string;
  readonly processArch: string;
  readonly processPlatform: string;
  readonly error?: { code?: string; message: string };
  readonly errorChain?: readonly VecLoadAttemptErrorWire[];
}

/**
 * Shape returned by `db:health`. All nullable fields are null when the
 * connection is unavailable so the UI can render an offline badge without
 * special-casing every property individually.
 */
export interface DbHealthResult {
  /** Whether the SQLite connection is currently open. */
  isOpen: boolean;
  /** Result of PRAGMA quick_check. Null if connection is closed. */
  quickCheckPassed: boolean | null;
  /** Count of foreign-key violations. Null if connection is closed. */
  foreignKeyViolations: number | null;
  /** Sample of FK-violation rows (up to 3). Empty when none. */
  foreignKeyViolationSample: Array<{
    table: string;
    rowid: number;
    parent: string;
    fkid: number;
  }>;
  /** DB file size in megabytes. Null if connection is closed. */
  dbSizeMb: number | null;
  /** Ratio of freelist pages to total pages (0.0–1.0). Null if closed. */
  freelistRatio: number | null;
  /** WAL file size in kilobytes. Null if closed or WAL absent. */
  walSizeKb: number | null;
  /** Whether the sqlite-vec extension was successfully loaded. */
  vecExtensionLoaded: boolean;
  /**
   * Structured diagnostic for the most recent sqlite-vec load attempt.
   * Null when the connection is unavailable. Renderer-safe — PII-bearing
   * fields (raw stack, absolute paths beyond packageName) are not surfaced.
   */
  vecDiagnostic: VecLoadDiagnosticWire | null;
  /** Highest migration version applied (PRAGMA user_version). 0 if none. */
  lastMigrationVersion: number;
  /** True when `fullCheck=true` was requested and integrity_check ran. */
  fullCheckRun: boolean;
  /** integrity_check result. Null unless fullCheckRun=true. */
  integrityCheckPassed: boolean | null;
}

/**
 * Result shape returned by `db:reset`.
 */
export interface DbResetResult {
  /**
   * Basename of the backup file taken before reset.
   * Null if backup failed or was not taken.
   */
  backupPath: string | null;
  /** True if the 5-step reset workflow succeeded. */
  success: boolean;
  /** Human-readable message suitable for a notification. */
  message: string;
}

/**
 * Result shape returned by `db:reloadVec` — user-triggered retry of the
 * sqlite-vec extension load. The renderer surfaces this through the
 * Thoth DB Health "Retry vec" button so a user can attempt recovery
 * after fixing an AV quarantine, missing redistributable, or stale
 * native binding without restarting the app.
 */
export interface DbReloadVecResult {
  /** Whether vec is loaded after the retry attempt. */
  ok: boolean;
  /** Renderer-safe diagnostic snapshot after the attempt. */
  diagnostic: VecLoadDiagnosticWire;
  /** Human-readable summary safe to display in a toast. */
  message: string;
}

/**
 * Result shape returned by `db:openBindingFolder` — opens the native
 * binding directory in the platform file manager so the user can
 * inspect, replace, or unblock the sqlite-vec binary.
 */
export interface DbOpenBindingFolderResult {
  /** Whether the platform shell accepted the open request. */
  opened: boolean;
  /** Folder that was targeted (renderer-safe, basename only). */
  folder: string | null;
  /** Human-readable message safe to display in a toast. */
  message: string;
}

const stages = [
  'preparing',
  'downloading',
  'hashing',
  'embedding',
  'retiring',
  'waiting',
  'failed',
  'ready',
] as const;
const reasons = [
  'busy',
  'low-disk',
  'checkpoint-pressure',
  'offline',
  'unavailable',
  'failed',
] as const;

export interface ReembedProgressWire {
  /** Opaque identifier. A new generation supersedes all earlier sequences. */
  readonly jobId: string;
  readonly generation: number;
  readonly sequence: number;
  readonly stage: (typeof stages)[number];
  readonly memory: Readonly<{ done: number; total: number }>;
  readonly code: Readonly<{ done: number; total: number }>;
  readonly reasonCode?: (typeof reasons)[number];
}

/**
 * Wire shape mirroring `EmbedderStatusSnapshot`. Read by the renderer
 * DB Health panel and emitted via `embedder:statusChanged` push events.
 */
export interface EmbedderStatusWire {
  /** Whether the embedder is warm and ready to embed. */
  readonly ready: boolean;
  /** True while the ONNX model is being downloaded or initialised. */
  readonly downloading: boolean;
  /** Optional download progress 0..1 — undefined when not downloading. */
  readonly progress?: number;
  readonly downloadTarget?: 'embedder' | 'reranker';
  readonly reembed?: ReembedProgressWire;
  /** Sanitised most-recent failure, if any. */
  readonly error?: { readonly code?: string; readonly message: string };
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function projectJob(job: ReembedProgressWire): ReembedProgressWire | undefined {
  if (
    typeof job.jobId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(job.jobId) ||
    !stages.includes(job.stage) ||
    !validCount(job.sequence) ||
    !validCount(job.generation) ||
    !validCount(job.memory?.done) ||
    !validCount(job.memory?.total) ||
    !validCount(job.code?.done) ||
    !validCount(job.code?.total)
  )
    return undefined;
  return Object.freeze({
    jobId: job.jobId,
    generation: job.generation,
    sequence: job.sequence,
    stage: job.stage,
    memory: Object.freeze({ done: job.memory.done, total: job.memory.total }),
    code: Object.freeze({ done: job.code.done, total: job.code.total }),
    ...(job.reasonCode && reasons.includes(job.reasonCode)
      ? { reasonCode: job.reasonCode }
      : {}),
  });
}

/** The same field allowlist applies to RPC replies and host broadcasts. */
export function projectEmbedderStatus(
  snapshot: EmbedderStatusWire,
): EmbedderStatusWire {
  const { downloadTarget, progress, error } = snapshot;
  const reembed = snapshot.reembed && projectJob(snapshot.reembed);
  const code = error?.code;
  return Object.freeze({
    ready: snapshot.ready === true,
    downloading: snapshot.downloading === true,
    ...(progress !== undefined && Number.isFinite(progress)
      ? { progress: Math.max(0, Math.min(1, progress)) }
      : {}),
    ...(downloadTarget === 'embedder' || downloadTarget === 'reranker'
      ? { downloadTarget }
      : {}),
    ...(reembed ? { reembed } : {}),
    ...(error
      ? {
          error: Object.freeze({
            message: 'The model could not load.',
            ...(code &&
            [
              'ENETUNREACH',
              'ENOSPC',
              'ETIMEDOUT',
              'ECONNRESET',
              'EAI_AGAIN',
            ].includes(code)
              ? { code }
              : {}),
          }),
        }
      : {}),
  });
}

/** Params for `embedder:status` — empty, but kept for shape consistency. */
export type EmbedderStatusParams = Record<string, never>;

/** Result for `embedder:status`. */
export interface EmbedderStatusResult {
  readonly status: EmbedderStatusWire;
}

/** Empty for local recovery. Workspace actions must identify the displayed job. */
export type EmbedderRetryParams =
  | Record<string, never>
  | {
      readonly workspaceRevision: string;
      readonly jobId: string;
    };

/**
 * Result for `embedder:retry`. Only local readiness sets ok. A workspace
 * acknowledgement identifies a scheduled pass and promises no progress.
 * `message` is renderer-safe for the toast.
 */
export interface EmbedderRetryResult {
  readonly queuedJobId?: string;
  readonly ok: boolean;
  readonly status: EmbedderStatusWire;
  readonly message: string;
}

export type EmbeddingProviderId =
  'voyage' | 'cohere' | 'jina' | 'openai-compat';

interface EmbeddingDestinationWire {
  readonly endpoint: string;
  readonly model: string;
  readonly dimension: number;
}

/** Local defaults are host-owned. Compatible servers use the local reranker. */
export type EmbeddingConfigWire =
  | { readonly providerId: 'local' }
  | (EmbeddingDestinationWire & {
      readonly providerId: 'openai-compat';
      readonly rerankModel?: never;
    })
  | (EmbeddingDestinationWire & {
      readonly providerId: Exclude<EmbeddingProviderId, 'openai-compat'>;
      readonly rerankModel?: string;
    });

export type EmbedderSettingsParams = Record<string, never>;

export interface EmbedderSettingsResult {
  /** Host-issued opaque binding to the displayed workspace. */
  readonly workspaceRevision: string;
  readonly config: EmbeddingConfigWire;
  readonly revision: number;
  readonly consentRequired: boolean;
  readonly optedIn: boolean;
  readonly hasKey: boolean;
  readonly effectiveProvider: EmbeddingConfigWire['providerId'];
  readonly reasonCode?:
    | NonNullable<ReembedProgressWire['reasonCode']>
    | 'consent-required'
    | 'missing-key'
    | 'invalid-response'
    | 'rate-limited'
    | 'timeout'
    | 'revision-conflict';
  readonly reembed?: ReembedProgressWire;
}

export interface EmbedderConfigureParams {
  readonly workspaceRevision: string;
  readonly expectedRevision: number;
  readonly config: EmbeddingConfigWire;
  readonly allowHosted: boolean;
}

/** A selection conflict returns the current snapshot with revision-conflict.
 * A stale workspace binding must be rejected before reading another root. */
export type EmbedderConfigureResult = EmbedderSettingsResult;

/** Write-only ingress to main. Never trace or persist the request payload. */
export type EmbedderKeyParams = {
  readonly workspaceRevision: string;
  readonly providerId: EmbeddingProviderId;
  readonly endpoint: string;
} & (
  | { readonly action: 'set'; readonly value: string }
  | { readonly action: 'delete'; readonly value?: never }
);

export interface EmbedderKeyResult {
  readonly hasKey: boolean;
}
