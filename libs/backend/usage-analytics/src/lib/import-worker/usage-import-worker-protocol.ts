/**
 * Message protocol between `UsageImportWorkerClient` (Electron main) and the
 * usage import utility process (`usage-import-worker.entry.ts`).
 *
 * Both sides parse every inbound message with these schemas, so a message is a
 * typed value on arrival and nothing is cast across the process boundary.
 */
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import type { CodexImportRoot } from '../usage-reconciliation.types';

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
}).strict();

/** The provider roots the worker scans; resolved on main and sent as data. */
export const usageImportRootsSchema = z.object({
  claudeRoots: rootList,
  codexRoots: z.array(z.union([absolutePath, codexImportRootSchema])).max(MAX_IMPORT_ROOTS),
});
export type UsageImportRoots = z.infer<typeof usageImportRootsSchema>;

/** Treat a validated legacy wire root as the ambient account. */
export function toCodexImportRoot(value: UsageImportRoots['codexRoots'][number]): CodexImportRoot {
  return typeof value === 'string'
    ? { root: resolve(value), accountRef: 'ambient', routeFingerprint: '' }
    : value;
}

/** What the host sends to start a worker: the database and the current roots. */
export const usageImportInitPayloadSchema = usageImportRootsSchema.extend({
  dbPath: z.string().min(1),
});
export type UsageImportInitPayload = z.infer<typeof usageImportInitPayloadSchema>;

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
