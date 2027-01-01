import type { PermissionLevel } from '@ptah-extension/shared';
import { SDK_TOKENS } from '../di/tokens';

export interface CallerCapProvider {
  /** Missing callers and unreadable permissions return undefined. */
  current(
    callerSessionId: string,
  ): { level: PermissionLevel; deny: readonly string[] } | undefined;
}

export const CALLER_CAP_PROVIDER_TOKEN = SDK_TOKENS.CALLER_CAP_PROVIDER;
