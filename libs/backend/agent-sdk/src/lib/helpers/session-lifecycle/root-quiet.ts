import type { SessionRecord } from './session-registry.service';

const waiters = new WeakMap<SessionRecord, Set<() => void>>();

export function isRootBusy(record: Pick<SessionRecord, 'turnInFlight' | 'nativeTurnActive' | 'rootSessionState'>): boolean {
  return record.turnInFlight ||
    record.nativeTurnActive === true ||
    (record.rootSessionState !== undefined && record.rootSessionState !== 'idle');
}

/**
 * Wait for this record's root boundary or retirement. Recheck ownership and
 * busy state synchronously before acting: another turn may already have begun.
 */
export function whenRootQuiet(record: SessionRecord, token: string): Promise<void> {
  if (record.token !== token || record.retired ||
      record.abortController.signal.aborted || !isRootBusy(record)) {
    return Promise.resolve();
  }
  let pending = waiters.get(record);
  if (!pending) {
    pending = new Set();
    waiters.set(record, pending);
  }
  const callbacks = pending;
  return new Promise((resolve) => {
    const wake = () => {
      record.abortController.signal.removeEventListener('abort', wake);
      callbacks.delete(wake);
      resolve();
    };
    callbacks.add(wake);
    record.abortController.signal.addEventListener('abort', wake, { once: true });
  });
}

export function notifyRootBoundary(record: SessionRecord): void {
  for (const wake of waiters.get(record) ?? []) wake();
}

export function isSubagentMessage(message: object): boolean {
  return 'parent_tool_use_id' in message && typeof message.parent_tool_use_id === 'string';
}
