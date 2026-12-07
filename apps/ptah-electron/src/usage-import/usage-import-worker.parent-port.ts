/**
 * Entry guard for `usage-import-worker.entry.ts`, imported FIRST so it
 * evaluates before the composition graph: run bare (no Electron utility
 * process), the bundle throws this one error at once. No `electron` import —
 * Electron provides `process.parentPort` in a utility process, and its
 * `message` events wrap the payload as `{ data }`.
 *
 * The message is mirrored in the app's ESM bundle gate (`WORKER_ENTRY_GUARDS`).
 */
export interface UsageImportParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

function isParentPort(value: unknown): value is UsageImportParentPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    'on' in value &&
    typeof value.on === 'function' &&
    'postMessage' in value &&
    typeof value.postMessage === 'function'
  );
}

function resolveParentPort(): UsageImportParentPort {
  const candidate: unknown = Reflect.get(process, 'parentPort');
  if (!isParentPort(candidate)) {
    throw new Error(
      'usage-import-worker.entry.ts must be run as an Electron utilityProcess (no parentPort)',
    );
  }
  return candidate;
}

export const usageImportParentPort: UsageImportParentPort = resolveParentPort();
