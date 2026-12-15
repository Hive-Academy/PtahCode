import { InjectionToken } from '@angular/core';

export interface CommandCenterOriginStamp {
  stamp(workspacePath: string, sessionId: string): void;
}

/** The application can bind a persistence adapter without chat-state importing it. */
export const COMMAND_CENTER_ORIGIN_STAMP =
  new InjectionToken<CommandCenterOriginStamp>('COMMAND_CENTER_ORIGIN_STAMP', {
    providedIn: 'root',
    factory: () => ({ stamp: () => undefined }),
  });
