/** Spaces (issue 2016): binds the host of `space:*`, desktop app only. */

import { randomUUID } from 'node:crypto';
import { app, session } from 'electron';
import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IMcpCallerCredentials,
  type ISecretStorage,
  type ISpaceHost,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { TOKENS, type WebviewManager } from '@ptah-extension/vscode-core';
import {
  SPACE_STATE_SERVICE,
  SpaceStateService,
} from '@ptah-extension/vscode-lm-tools';
import type { Logger } from '@ptah-extension/vscode-core';
import { AppConnectionManager } from '../spaces/app-connection-manager';
import { SpaceConnectionStore } from '../spaces/space-connection-store';
import { SpaceDocumentRegistry } from '../spaces/space-document-registry';
import { setSpaceDocumentSource } from '../spaces/space-frame-host';
import { clearSpaceOriginData } from '../spaces/space-session-hooks';

/**
 * Disposes the App connection manager of the registered Spaces host. Set by
 * {@link registerSpaceHost}; a no-op until then. It never creates the manager,
 * so a quit with Spaces unused does not construct it.
 */
let disposeSpaceConnectionsImpl: () => Promise<void> = () => Promise.resolve();

/** Quit hook: closes the MCP app sessions and drains the pending state writes. */
export function disposeSpaceConnections(): Promise<void> {
  return disposeSpaceConnectionsImpl();
}

export function registerSpaceHost(
  container: DependencyContainer,
  logger: Logger,
): void {
  const spaceState = new SpaceStateService(async (payload) =>
    container
      .resolve<Pick<WebviewManager, 'sendMessage'>>(TOKENS.WEBVIEW_MANAGER)
      .sendMessage('ptah.main', MESSAGE_TYPES.SPACE_NAVIGATE, payload),
  );
  container.registerInstance(SPACE_STATE_SERVICE, spaceState);

  const registry = new SpaceDocumentRegistry();
  container.registerInstance(SpaceDocumentRegistry, registry);

  if (!(
    process.env['PTAH_E2E'] === '1' && process.env['PTAH_E2E_SPACE_FIXTURE_DIR']
  )) {
    setSpaceDocumentSource(registry);
  }

  let managerRef: AppConnectionManager | null = null;
  disposeSpaceConnectionsImpl = async () => {
    const manager = managerRef;
    managerRef = null;
    await manager?.dispose();
  };
  let storeRef: SpaceConnectionStore | null = null;

  const broadcastTeardown = async (payload: {
    host: string;
    spaceKey: string;
    instanceId?: string;
  }): Promise<void> => {
    try {
      await container
        .resolve<Pick<WebviewManager, 'sendMessage'>>(TOKENS.WEBVIEW_MANAGER)
        .sendMessage('ptah.main', MESSAGE_TYPES.SPACE_TEARDOWN, payload);
    } catch (error: unknown) {
      // degradation-audit: reported - main has revoked the instance even if the renderer is gone.
      logger.warn('Could not deliver Space teardown', error);
    }
  };
  registry.subscribeTeardown((host, spaceKey) => {
    managerRef?.teardownDocument(host, spaceKey);
    void broadcastTeardown({ host, spaceKey });
  });

  const ensureStore = (provider: DependencyContainer): SpaceConnectionStore => {
    if (!storeRef) {
      storeRef = new SpaceConnectionStore({
        state: provider.resolve<IStateStorage>(PLATFORM_TOKENS.STATE_STORAGE),
        secrets: provider.resolve<ISecretStorage>(
          PLATFORM_TOKENS.SECRET_STORAGE,
        ),
        clearOriginData: (host) =>
          clearSpaceOriginData(session.defaultSession, host),
        logger,
        onBeforeRemove: (connectionId) =>
          managerRef?.teardownConnection(connectionId),
        onAfterRemove: (host) => {
          registry.evictHost(host);
        },
        onConnectionSaved: (connection) => {
          managerRef?.onConnectionUpdated(connection);
        },
      });
    }
    return storeRef;
  };

  const ensureManager = (
    provider: DependencyContainer,
  ): AppConnectionManager => {
    if (!managerRef) {
      const store = ensureStore(provider);
      managerRef = new AppConnectionManager({
        store,
        state: provider.resolve<IStateStorage>(PLATFORM_TOKENS.STATE_STORAGE),
        registry,
        logger,
        onInstanceClosed: (instanceId) => spaceState.unbindInstance(instanceId),
        onSpaceTeardown: (payload) => {
          void broadcastTeardown(payload);
        },
      });
    }
    return managerRef;
  };

  container.register(SpaceConnectionStore, {
    useFactory: instanceCachingFactory((provider) => ensureStore(provider)),
  });

  container.register(AppConnectionManager, {
    useFactory: instanceCachingFactory((provider) => ensureManager(provider)),
  });

  container.register<ISpaceHost>(PLATFORM_TOKENS.SPACE_HOST, {
    useFactory: instanceCachingFactory((provider): ISpaceHost => {
      const store = ensureStore(provider);
      const manager = ensureManager(provider);
      return {
        listConnections: () => store.listConnections(),
        saveConnection: (params) => store.saveConnection(params),
        removeConnection: (connectionId) =>
          store.removeConnection(connectionId),
        listSpaces: (params) => manager.listSpaces(params),
        openSpace: async (params) => {
          const result = await manager.openSpace(params);
          return result.ok
            ? {
                ...result,
                hostVersion: app.getVersion(),
                hostLocale:
                  app.getPreferredSystemLanguages?.()[0] || app.getLocale?.(),
              }
            : result;
        },
        appRequest: (params) => manager.appRequest(params),
        closeSpace: (params) => manager.closeSpace(params),
        bindSession: async ({ sessionId, spaceInstanceId, snapshot }) => {
          if (!manager.hasInstance(spaceInstanceId)) return { ok: false };
          void spaceState.bindSession(sessionId, spaceInstanceId, snapshot);
          return { ok: true };
        },
        resolveNavigateResult: async ({ requestId, ...outcome }) => ({
          ok: spaceState.resolveNavigateResult(requestId, outcome),
        }),
        reportSpaceState: (params) => manager.reportSpaceState(params),
      };
    }),
  });

  if (
    app.isPackaged === false &&
    process.env['PTAH_E2E'] === '1' &&
    process.env['PTAH_E2E_SPACE_TOOL_BRIDGE'] === '1'
  ) {
    (globalThis as Record<string, unknown>)['__ptahE2eSpaceTools'] = {
      activeInstanceId: (spaceId: string) =>
        managerRef?.activeInstanceId(spaceId),
      callBoundSpaceMcp: async (
        sessionId: string,
        rpcBody: Record<string, unknown>,
      ): Promise<unknown> => {
        if (
          !container.isRegistered(PLATFORM_TOKENS.MCP_SERVER_STATUS) ||
          !container.isRegistered(PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS)
        ) {
          throw new Error(
            'MCP server status or caller credentials are not registered',
          );
        }
        const status = container.resolve<{ getPort(): number | null }>(
          PLATFORM_TOKENS.MCP_SERVER_STATUS,
        );
        const port = status.getPort();
        if (!port) {
          throw new Error('CodeExecutionMCP HTTP server is not running');
        }
        const credentials = container.resolve<IMcpCallerCredentials>(
          PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
        );
        const subject = `e2e-space:${sessionId}:${randomUUID()}`;
        const token = credentials.issue(
          {
            kind: 'session',
            sessionId,
            capability: 'privileged',
            toolProfile: 'apps',
          },
          subject,
          60_000,
        );
        try {
          const response = await fetch(
            `http://localhost:${port}/session/${encodeURIComponent(sessionId)}/profile/apps`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${token}`,
              },
              body: JSON.stringify(rpcBody),
            },
          );
          if (!response.ok) {
            throw new Error(`MCP HTTP status ${response.status}`);
          }
          return await response.json();
        } finally {
          credentials.revokeSubject(subject);
        }
      },
    };
  }
}
