import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';

export type RpcSource =
  | { kind: 'desktop'; windowId?: number }
  | { kind: 'remote'; deviceId: string; clientId: string };
export const INTERNAL_SOURCE = { kind: 'internal' } as const;
export type GuardSource = RpcSource | typeof INTERNAL_SOURCE;

const scope = new AsyncLocalStorage<{ source: RpcSource; active: boolean }>();

export function runWithRpcSource<T>(
  source: RpcSource,
  fn: () => Promise<T>,
): Promise<T> {
  const dispatch = { source, active: true };
  return scope.run(dispatch, async () => {
    try {
      return await fn();
    } finally {
      // Descendants can outlive their dispatch and retain its store.
      dispatch.active = false;
    }
  });
}

export function currentRpcSource(): GuardSource {
  const dispatch = scope.getStore();
  return dispatch?.active ? dispatch.source : INTERNAL_SOURCE;
}

export function runDetached<T>(fn: () => T): T {
  return scope.exit(fn);
}

const salt = randomBytes(32);

/** Log correlation only. Dispatch and matching always use the original ID. */
export function clientIdReference(id: string): string {
  return (
    'cid#' +
    createHash('sha256').update(salt).update(id).digest('hex').slice(0, 8)
  );
}
