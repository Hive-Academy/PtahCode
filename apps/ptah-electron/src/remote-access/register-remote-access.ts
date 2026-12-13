import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { app } from 'electron';
import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import {
  createRemoteAccessService,
  REMOTE_ACCESS_SERVICE,
  RemoteAccessRpcHandlers,
  type RemoteAccessService,
} from '@ptah-extension/remote-access';
import type { IpcBridge } from '../ipc/ipc-bridge';
import { ElectronRemoteGateway } from './electron-remote-gateway';
import { electronRemotePlatform } from './electron-remote-platform';

const REMOTE_BRIDGE = Symbol('RemoteAccessBridge');

export function registerRemoteAccess(container: DependencyContainer): void {
  container.register(REMOTE_ACCESS_SERVICE, {
    useFactory: instanceCachingFactory((provider) => {
      const bridge = provider.resolve<IpcBridge>(REMOTE_BRIDGE);
      const logger = provider.resolve<Logger>(TOKENS.LOGGER);
      return createRemoteAccessService({
        platform: electronRemotePlatform(),
        appVersion: app.getVersion(),
        writeLog: (line) => logger.info(line),
        gateway: new ElectronRemoteGateway(provider, bridge),
        notifier: {
          notify: (type, payload) => bridge.sendToRenderer({ type, payload }),
        },
      });
    }),
  });
  container.registerSingleton(RemoteAccessRpcHandlers);
}

export function wireRemoteAccess(
  container: DependencyContainer,
  bridge: IpcBridge,
): void {
  container.registerInstance(REMOTE_BRIDGE, bridge);
  const service = container.resolve<RemoteAccessService>(REMOTE_ACCESS_SERVICE);
  bridge.setRemotePushSink(service.hub);
}
