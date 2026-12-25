/** Spaces (issue 2016): binds the host of `space:*`, desktop app only. */

import { session } from 'electron';
import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type ISecretStorage,
  type ISpaceHost,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import { SpaceConnectionStore } from '../spaces/space-connection-store';
import { clearSpaceOriginData } from '../spaces/space-session-hooks';

export function registerSpaceHost(
  container: DependencyContainer,
  logger: Logger,
): void {
  container.register<ISpaceHost>(PLATFORM_TOKENS.SPACE_HOST, {
    useFactory: instanceCachingFactory(
      (provider) =>
        new SpaceConnectionStore({
          state: provider.resolve<IStateStorage>(PLATFORM_TOKENS.STATE_STORAGE),
          secrets: provider.resolve<ISecretStorage>(
            PLATFORM_TOKENS.SECRET_STORAGE,
          ),
          clearOriginData: (host) =>
            clearSpaceOriginData(session.defaultSession, host),
          logger,
        }),
    ),
  });
}
