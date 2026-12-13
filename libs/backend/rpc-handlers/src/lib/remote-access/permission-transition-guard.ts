import { AsyncLocalStorage } from 'node:async_hooks';
import { inject, injectable } from 'tsyringe';
import { RpcUserError, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { introducesYolo, type PermissionFields } from './permission-fields';
import type { GuardSource } from './rpc-caller-context';

export class RemotePermissionRefusal extends RpcUserError {
  constructor(code: 'REMOTE_YOLO_FORBIDDEN' | 'REMOTE_FORBIDDEN') {
    super('Remote permission change refused', code);
  }
}

export class GuardReentryError extends Error {
  constructor() {
    super('Nested permission transaction');
  }
}

export interface GuardTransaction {
  readonly source: GuardSource;
  readonly active: boolean;
}

@injectable()
export class PermissionTransitionGuard {
  private tail = Promise.resolve();
  private readonly current = new AsyncLocalStorage<
    GuardTransaction & { method: string }
  >();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'warn'>,
  ) {}

  async serialize<T>(
    source: GuardSource,
    method: string,
    work: (tx: GuardTransaction) => Promise<T>,
  ): Promise<T> {
    if (this.current.getStore()?.active) throw new GuardReentryError();
    const run = this.tail.then(() => {
      const tx = { source, method, active: true };
      return this.current.run(tx, async () => {
        try {
          return await work(tx);
        } finally {
          tx.active = false;
        }
      });
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  check(
    tx: GuardTransaction,
    compute: () => { before: PermissionFields; after: PermissionFields },
  ): void {
    const current = this.current.getStore();
    if (!current?.active || current !== tx)
      throw new Error('Inactive permission transaction');
    if (tx.source.kind !== 'remote') return;
    let code: 'REMOTE_YOLO_FORBIDDEN' | 'REMOTE_FORBIDDEN';
    try {
      const { before, after } = compute();
      if (!introducesYolo(before, after).length) return;
      code = 'REMOTE_YOLO_FORBIDDEN';
    } catch {
      code = 'REMOTE_FORBIDDEN';
    }
    this.logger.warn('Remote permission change refused', {
      method: current.method,
      deviceId: tx.source.deviceId,
    });
    throw new RemotePermissionRefusal(code);
  }
}
