import { Injectable, inject, type Provider } from '@angular/core';
import {
  COMMAND_CENTER_ORIGIN_STAMP,
  type CommandCenterOriginStamp,
} from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';

interface PendingStamp {
  promise: Promise<void>;
  retry: boolean;
}

@Injectable({ providedIn: 'root' })
export class CommandCenterOriginStampAdapter implements CommandCenterOriginStamp {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly settled = new Set<string>();
  private readonly pending = new Map<string, PendingStamp>();

  stamp(workspacePath: string, sessionId: string): void {
    void this.stampAndWait(workspacePath, sessionId);
  }

  stampAndWait(workspacePath: string, sessionId: string): Promise<void> {
    const key = JSON.stringify([workspacePath, sessionId]);
    if (this.settled.has(key)) return Promise.resolve();
    const existing = this.pending.get(key);
    if (existing) {
      existing.retry = true;
      return existing.promise;
    }

    const pending: PendingStamp = {
      retry: false,
      promise: Promise.resolve().then(async () => {
        try {
          while (!(await this.tryStamp(sessionId))) {
            if (!pending.retry) return;
            pending.retry = false;
          }
          this.settled.add(key);
        } finally {
          this.pending.delete(key);
        }
      }),
    };
    this.pending.set(key, pending);
    return pending.promise;
  }

  /** True for a successful write or a definitive root-eligibility refusal. */
  private async tryStamp(sessionId: string): Promise<boolean> {
    try {
      const result = await this.rpc.call(
        'session:setOrganization',
        { sessionId, origin: 'command-center' },
        { timeout: 5000 },
      );
      if (result.success) return result.data?.ok === true;
      return (
        result.errorCode === 'INVALID_PARAMS' &&
        result.error === 'command-center origin requires a root session'
      );
    } catch {
      // degradation-audit: optional-capability — the origin stamp is optional; the next stamp trigger retries it
      return false;
    }
  }
}

export function provideCommandCenterOriginStamp(): Provider[] {
  return [
    {
      provide: COMMAND_CENTER_ORIGIN_STAMP,
      useExisting: CommandCenterOriginStampAdapter,
    },
  ];
}
