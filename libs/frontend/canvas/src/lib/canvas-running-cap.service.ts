import { Injectable, inject, signal } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  DEFAULT_MAX_RUNNING_SESSIONS,
  RUNNING_CAP_SETTING_KEY,
  normalizeRunningLimit,
} from './canvas-running-cap';

const SETTING_READ_TIMEOUT_MS = 5000;

/**
 * The canvas running-session limit, read from the `canvas.maxRunningSessions`
 * setting. `refresh` re-reads it, so a change made in Settings applies the next
 * time the canvas opens or comes back into view. An unreadable or invalid value
 * keeps the default (15); 0 means no limit.
 */
@Injectable({ providedIn: 'root' })
export class CanvasRunningCapService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly _limit = signal(DEFAULT_MAX_RUNNING_SESSIONS);
  readonly limit = this._limit.asReadonly();

  async refresh(): Promise<void> {
    try {
      const result = await this.rpc.call(
        'settings:get',
        { key: RUNNING_CAP_SETTING_KEY },
        { timeout: SETTING_READ_TIMEOUT_MS },
      );
      // A failed read keeps the current limit; a stored value that is not valid becomes the default.
      if (result.success && result.data?.success) {
        this._limit.set(normalizeRunningLimit(result.data.value));
      }
    } catch {
      // degradation-audit: optional-capability - an unreadable setting keeps the current limit.
    }
  }
}
