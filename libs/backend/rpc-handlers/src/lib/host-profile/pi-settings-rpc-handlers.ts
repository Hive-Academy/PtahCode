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
  ) {}

  register(): void {
    this.rpc.registerMethod<PiSettingsAction, PiSettingsResult>(
      'provider:piSettings',
      async (action) => {
        if (currentRpcSource().kind !== 'desktop')
          throw new Error('Pi settings require the desktop window.');
        const handle = this.settings();
        if (!handle)
          return {
            status: 'unavailable',
            reason: 'Pi settings are unavailable.',
            supported: false,
            enabled: false,
            consent: false,
            sources: [],
          };
        return handle(action);
      },
    );
  }
}
