/**
 * Message protocol between `UsageImportWorkerClient` (Electron main) and the
 * usage import utility process (`usage-import-worker.entry.ts`).
 *
 * Both sides parse every inbound message with these schemas, so a message is a
 * typed value on arrival and nothing is cast across the process boundary.
 */
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import type { CodexImportCoverage, CodexImportRoot } from '../usage-reconciliation.types';

export const MAX_IMPORT_ROOTS = 64;
export const MAX_IMPORT_PATH_LENGTH = 4096;

const absolutePath = z
  .string()
  .min(1)
  .max(MAX_IMPORT_PATH_LENGTH)
  .refine((path) => isAbsolute(path), { message: 'root must be an absolute path' });

const rootList = z.array(absolutePath).max(MAX_IMPORT_ROOTS);

// The worker validates the wire shape before normalization. The source
// normalizer accepts relative strings and strips unknown record fields.
const codexImportRootSchema = z.object({
  root: absolutePath,
  accountRef: z.string().min(1).max(128),
  routeFingerprint: z.string().regex(/^[0-9a-f]*$/u),
  /** Canonical home that owns `root`; absent on a legacy record, which is then not revalidated. */
  homePath: absolutePath.optional(),
}).strict().refine(({ homePath, routeFingerprint }) => homePath === undefined || routeFingerprint.length > 0);

/** Coverage of one provider's root listing; see `CodexImportCoverage`. */
export const usageImportCoverageSchema = z.enum(['complete', 'partial']);

/**
 * Coverage of each root-listed provider. Claude and Codex are tracked by name and
 * not by collector index, because they are not import collectors. A field left
 * out by an older host means `'complete'`, which is what that host claimed before.
 */
export const usageImportRootCoverageSchema = z.object({
  claude: usageImportCoverageSchema.default('complete'),
  codex: usageImportCoverageSchema.default('complete'),
}).strict();
export type UsageImportRootCoverage = z.output<typeof usageImportRootCoverageSchema>;

export const COMPLETE_ROOT_COVERAGE: UsageImportRootCoverage = Object.freeze({ claude: 'complete', codex: 'complete' });

/**
 * The provider roots the worker scans; resolved on main and sent as data.
 * `coverage` tells whether each list holds every root the host knows about.
 */
export const usageImportRootsSchema = z.object({
  claudeRoots: rootList,
  codexRoots: z.array(z.union([absolutePath, codexImportRootSchema])).max(MAX_IMPORT_ROOTS),
  coverage: usageImportRootCoverageSchema.default(() => ({ ...COMPLETE_ROOT_COVERAGE })),
});
/** Roots as a host supplies them: `coverage` is optional and defaults to complete. */
export type UsageImportRoots = z.input<typeof usageImportRootsSchema>;
/** Roots after validation: `coverage` is always present. */
export type ParsedUsageImportRoots = z.output<typeof usageImportRootsSchema>;

/** Treat a validated legacy wire root as the ambient account. */
export function toCodexImportRoot(value: ParsedUsageImportRoots['codexRoots'][number]): CodexImportRoot {
  return typeof value === 'string'
    ? { root: resolve(value), accountRef: 'ambient', routeFingerprint: '' }
    : value;
}

/** What the host sends to start a worker: the database and the current roots. */
export const usageImportInitPayloadSchema = usageImportRootsSchema.extend({
  dbPath: z.string().min(1),
});
/** Init payload as a host supplies it: `coverage` is optional and defaults to complete. */
export type UsageImportInitPayload = z.input<typeof usageImportInitPayloadSchema>;
/** Init payload after validation: `coverage` is always present. */
export type ParsedUsageImportInitPayload = z.output<typeof usageImportInitPayloadSchema>;

/** One provider's root listing as the host found it, before the wire cap. */
export interface UsageImportRootListing<T> {
  readonly roots: readonly T[];
  /** Defaults to `'complete'`. */
  readonly coverage?: CodexImportCoverage;
}

function capListing<T>(listing: UsageImportRootListing<T>, valid: (root: T) => boolean): { roots: T[]; coverage: CodexImportCoverage } {
  const kept = listing.roots.filter(valid);
  const dropped = kept.length !== listing.roots.length;
  const truncated = kept.length > MAX_IMPORT_ROOTS;
  return {
    roots: truncated ? kept.slice(0, MAX_IMPORT_ROOTS) : kept,
    coverage: dropped || truncated || listing.coverage === 'partial' ? 'partial' : 'complete',
  };
}

/** Keeps only the wire fields of a record, so an extra runtime field does not fail the strict schema. */
function toWireCodexRoot(root: string | CodexImportRoot): string | CodexImportRoot {
  if (typeof root === 'string') return root;
  const { root: path, accountRef, routeFingerprint, homePath } = root;
  return { root: path, accountRef, routeFingerprint, ...(homePath === undefined ? {} : { homePath }) };
}

const isWireCodexRoot = (root: string | CodexImportRoot): boolean =>
  typeof root === 'string' ? absolutePath.safeParse(root).success : codexImportRootSchema.safeParse(root).success;

/**
 * Builds the wire roots from the host's listings. A root the wire schema would
 * refuse is dropped, and a list longer than `MAX_IMPORT_ROOTS` keeps its first
 * roots, so one bad root cannot fail the whole payload. Either one marks only
 * that provider `'partial'`: the other provider's coverage is not changed.
 */
export function toUsageImportRoots(
  claude: UsageImportRootListing<string>,
  codex: UsageImportRootListing<string | CodexImportRoot>,
): ParsedUsageImportRoots {
  const claudeRoots = capListing(claude, (root) => absolutePath.safeParse(root).success);
  const codexRoots = capListing({ ...codex, roots: codex.roots.map(toWireCodexRoot) }, isWireCodexRoot);
  return {
    claudeRoots: claudeRoots.roots,
    codexRoots: codexRoots.roots,
    coverage: { claude: claudeRoots.coverage, codex: codexRoots.coverage },
  };
}

// ---------------------------------------------------------------------------
// Host -> worker
// ---------------------------------------------------------------------------

export const usageImportWorkerInboundSchema = z.discriminatedUnion('type', [
  usageImportInitPayloadSchema.extend({ type: z.literal('init') }),
  usageImportRootsSchema.extend({ type: z.literal('roots') }),
  z.object({ type: z.literal('refresh') }),
  z.object({ type: z.literal('shutdown') }),
]);
export type UsageImportWorkerInbound = z.infer<typeof usageImportWorkerInboundSchema>;

// ---------------------------------------------------------------------------
// Worker -> host
// ---------------------------------------------------------------------------

export const usageImportLogLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
export type UsageImportLogLevel = z.infer<typeof usageImportLogLevelSchema>;

/** An `Error` logged in the worker; the host rebuilds a real `Error` from it. */
export const usageImportWorkerErrorSchema = z.object({
  name: z.string(),
  message: z.string(),
  stack: z.string().optional(),
});
export type UsageImportWorkerError = z.infer<typeof usageImportWorkerErrorSchema>;

export const usageImportWorkerOutboundSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('init-failed'), message: z.string() }),
  /** Observability only: the host learns import state from `usage_import_status`. */
  z.object({
    type: z.literal('pass'),
    changed: z.boolean(),
    durationMs: z.number().finite().nonnegative(),
  }),
  z.object({
    type: z.literal('log'),
    level: usageImportLogLevelSchema,
    message: z.string(),
    context: z.record(z.string(), z.unknown()).optional(),
    error: usageImportWorkerErrorSchema.optional(),
  }),
  z.object({ type: z.literal('stopped') }),
]);
export type UsageImportWorkerOutbound = z.infer<typeof usageImportWorkerOutboundSchema>;

/**
 * JSON-safe copy of a log context. Structured clone rejects functions and
 * native handles, which would turn a log call into a worker crash; anything
 * that does not survive JSON is replaced by a marker.
 */
export function toTransferableLogContext(context: unknown): Record<string, unknown> | undefined {
  if (context === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(JSON.stringify(context) ?? 'null');
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed));
    }
    return { value: parsed };
  } catch (error: unknown) {
    return { unserializableContext: error instanceof Error ? error.message : String(error) };
  }
}
