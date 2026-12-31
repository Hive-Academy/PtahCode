import { currentRpcSource } from '../remote-access/rpc-caller-context';
import type {
  PiSettingsAction,
  PiSettingsResult,
} from '@ptah-extension/shared';
import type { RpcHandler } from '@ptah-extension/vscode-core';

export const PI_SETTINGS_PORT = Symbol('piSettings');
export type PiSettingsPort = (
  action: PiSettingsAction,
) => Promise<PiSettingsResult>;

export class PiSettingsRpcHandlers {
  constructor(
    private readonly rpc: RpcHandler,
    private readonly settings: () => PiSettingsPort | undefined,
    /** Drops the cached auth status, which reports whether Pi has a model. */
    private readonly invalidateAuthStatus: () => void,
  ) {}

  register(): void {
    this.rpc.registerMethod<PiSettingsAction, PiSettingsResult>(
      'provider:piSettings',
      async (action) => {
        if (currentRpcSource().kind === 'internal')
          throw new Error('Pi settings require the desktop window.');
        const handle = this.settings();
        if (!handle)
          return {
            status: 'unavailable',
            reason: 'Pi settings are unavailable.',
            supported: false,
            consent: false,
            sources: [],
          };
        try {
          return await handle(action);
        } finally {
          // A failed reply can follow a completed write, so drop it either way.
          // The request is not validated yet, so it can be null here.
          if (action?.action === 'save' || action?.action === 'withdraw')
            this.invalidateAuthStatus();
        }
      },
    );
  }
}
