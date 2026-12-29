/**
 * MCP Server Directory RPC Handlers
 *
 * Handles MCP server discovery and installation RPC methods:
 * - mcpDirectory:search - Search the Official MCP Registry
 * - mcpDirectory:getDetails - Get detailed server info
 * - mcpDirectory:install - Install server to CLI/IDE targets
 * - mcpDirectory:uninstall - Remove server from targets
 * - mcpDirectory:listInstalled - List all installed MCP servers
 * - mcpDirectory:makeGlobal - Promote a workspace install to every workspace
 * - mcpDirectory:getPopular - Get popular/trending servers (cached)
 *
 * Lifted from
 * `apps/ptah-extension-vscode/src/services/rpc/handlers/` so all three apps
 * (VS Code, Electron, CLI) consume it via `registerAllRpcHandlers()`.
 * Replaced `vscode.workspace.workspaceFolders` with `IWorkspaceProvider`
 * (PLATFORM_TOKENS.WORKSPACE_PROVIDER) for platform parity.
 *
 * ## Install records an explicit workspace ON (TASK_2026_560, N6)
 *
 * After `mcpDirectory:install` writes at least one WORKSPACE-scope target
 * (`.mcp.json`, `.vscode/mcp.json`, `.cursor/mcp.json`, `opencode.json`), it
 * calls `ICapabilityResolver.setExplicit(root, 'mcp', serverKey, true)`. That
 * write is kept even when it equals the inherited value, so a server whose
 * name is also declared in a user-scope file (Codex, Copilot, ...) is still
 * approved for the workspace when Claude's native auto-approval is off.
 *
 * A GLOBAL-only install (Codex, Copilot, Antigravity targets) writes no
 * capability entry at all: a user-scope declaration already defaults ON, and
 * a workspace entry would pin only the active workspace while every other
 * workspace inherits. The global layer is never written by install.
 *
 * A failed capability write never fails the install. The result carries a
 * `capabilityWarning` naming the server; the resolver's own error text stays
 * in the log.
 *
 * ## Install scope (TASK_2026_853, D-4)
 *
 * `mcpDirectory:install` records a WORKSPACE intent by default, so no other
 * workspace's reconcile writes the server. A workspace install with no folder
 * open, or one naming a home-folder target (Codex, Copilot, Antigravity), is
 * refused with fixed copy before anything is recorded or written. `global` is
 * the explicit opt-in. `mcpDirectory:makeGlobal` promotes a workspace install;
 * home-folder targets are added only when the caller lists them.
 */

import { injectable, inject } from 'tsyringe';
import type { DependencyContainer } from 'tsyringe';
import {
  Logger,
  RpcHandler,
  RpcUserError,
  TOKENS,
  IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  classifyMcpScope,
  MCP_DIRECTORY_CALL_FAILURE_COPY,
  MCP_INSTALL_RESULT_COPY,
  MCP_REGISTRY_ERROR_MESSAGES,
  type McpDirectoryCallFailureCode,
} from '@ptah-extension/shared';
import {
  HARNESS_SYNC_TOKENS,
  McpIntentPersistError,
  type HarnessReconcilerService,
} from '@ptah-extension/harness-sync';
import type {
  ISecretStorage,
  IWorkspaceProvider,
  IUserInteraction,
  IHttpServerProvider,
  IOAuthCallbackListener,
} from '@ptah-extension/platform-core';
import {
  McpRegistryProvider,
  McpRegistrySourceRegistry,
  McpImportSecretStore,
  McpInstallService,
  refreshBoundMcpGateway,
  McpOAuthService,
  McpOAuthInstalledManifestStore,
  createMcpOAuthTokenStore,
  OAuthDiscoveryError,
  OAUTH_DISCOVERY_ERROR_NAME,
} from '@ptah-extension/cli-agent-runtime';
import type {
  McpDirectorySearchParams,
  McpDirectorySearchResult,
  McpDirectoryGetDetailsParams,
  McpDirectoryGetDetailsResult,
  McpDirectoryScopedInstallParams,
  McpDirectoryScopedInstallResult,
  McpDirectoryMakeGlobalParams,
  McpDirectoryMakeGlobalResult,
  McpDirectoryUninstallParams,
  McpDirectoryUninstallResult,
  McpDirectoryListInstalledParams,
  McpDirectoryListInstalledResult,
  McpDirectorySetStdioApprovalParams,
  McpDirectorySetStdioApprovalResult,
  McpDirectoryGetPopularParams,
  McpDirectoryGetPopularResult,
  McpDirectoryConnectOAuthParams,
  McpDirectoryConnectOAuthResult,
  McpDirectoryProbeOAuthDiscoveryParams,
  McpDirectoryProbeOAuthDiscoveryResult,
  McpOAuthFailureReason,
  McpDirectoryOAuthStatusParams,
  McpDirectoryOAuthStatusResult,
  McpDirectoryDisconnectOAuthParams,
  McpDirectoryDisconnectOAuthResult,
  McpDirectoryListOAuthConnectedParams,
  McpDirectoryListOAuthConnectedResult,
  McpDirectoryGetOAuthRedirectUriParams,
  McpDirectoryGetOAuthRedirectUriResult,
  McpRegistrySourceKind,
  McpInstallResult,
  McpInstallTarget,
  InstalledMcpServer,
  ICapabilityResolver,
  RpcMethodName,
} from '@ptah-extension/shared';
import {
  UninstallMcpSchema,
  InstallMcpSchema,
  MakeMcpGlobalSchema,
  SetMcpStdioApprovalSchema,
  MCP_APPROVAL_COMMAND_CHANGED_ERROR,
  MCP_APPROVAL_INVALID_ERROR,
  mcpApprovalFailureCopy,
  MCP_INSTALL_INVALID_ERROR,
  MCP_NO_WORKSPACE_ERROR,
  MCP_HOME_TARGET_NEEDS_GLOBAL_ERROR,
  mcpMakeGlobalFailureCopy,
  ConnectOAuthSchema,
  ProbeOAuthDiscoverySchema,
  OAuthStatusSchema,
  DisconnectOAuthSchema,
} from './mcp-directory-rpc.schema';
import { createMcpImportSecretSlots } from './mcp-import-secret-slots';

function isMcpRegistryShapeError(
  error: unknown,
): error is { code: 'MCP_REGISTRY_SHAPE_UNKNOWN' } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'MCP_REGISTRY_SHAPE_UNKNOWN'
  );
}

@injectable()
export class McpDirectoryRpcHandlers {
  static readonly METHODS = [
    'mcpDirectory:search',
    'mcpDirectory:getDetails',
    'mcpDirectory:install',
    'mcpDirectory:uninstall',
    'mcpDirectory:listInstalled',
    'mcpDirectory:setStdioApproval',
    'mcpDirectory:makeGlobal',
    'mcpDirectory:getPopular',
    'mcpDirectory:connectOAuth',
    'mcpDirectory:probeOAuthDiscovery',
    'mcpDirectory:oauthStatus',
    'mcpDirectory:disconnectOAuth',
    'mcpDirectory:listOAuthConnected',
    'mcpDirectory:getOAuthRedirectUri',
  ] as const satisfies readonly RpcMethodName[];

  private readonly registryProvider: McpRegistryProvider;
  private readonly sourceRegistry = new McpRegistrySourceRegistry();
  /**
   * Assigned in the constructor, not here: the reconciler comes from the
   * container, and a field initializer runs before the constructor body has it.
   */
  private readonly installService: McpInstallService;
  private readonly oauthManifest = new McpOAuthInstalledManifestStore();
  private readonly oauthService: McpOAuthService;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecretsService: IAuthSecretsService,
    @inject(PLATFORM_TOKENS.USER_INTERACTION)
    private readonly userInteraction: IUserInteraction,
    @inject(PLATFORM_TOKENS.HTTP_SERVER_PROVIDER)
    private readonly httpServerProvider: IHttpServerProvider,
    @inject(PLATFORM_TOKENS.SECRET_STORAGE)
    secretStorage: ISecretStorage,
    @inject(PLATFORM_TOKENS.DI_CONTAINER)
    private readonly container: DependencyContainer,
  ) {
    this.registryProvider = new McpRegistryProvider(this.logger);
    this.sourceRegistry.register(this.registryProvider);

    // Installing an MCP server records an intent and asks the reconciler to
    // apply it; the per-target config writers live behind `IHarnessMcpFacet`
    // (TASK_2026_278 Batch 2). A host without `harness-sync` gets a service
    // that reports a clear error per target rather than a second write path.
    //
    // It is given the handler's OAuth manifest store because `listInstalled`
    // reads through THAT INSTANCE. A second store built inside the install
    // service would be a parallel reader of the same file with its own
    // staleness — the exact defect TASK_2026_375 fixed for the chat path.
    this.installService = new McpInstallService(
      container.isRegistered(HARNESS_SYNC_TOKENS.RECONCILER)
        ? container.resolve<HarnessReconcilerService>(
            HARNESS_SYNC_TOKENS.RECONCILER,
          )
        : null,
      undefined,
      {
        oauth: this.oauthManifest,
        // Every install through this handler comes from the marketplace UI,
        // which only the user can drive, so its stdio commands need no
        // second approval (#1506).
        provenance: 'user',
        // Results carry fixed copy only; the raw cause lands here.
        warn: (message, detail) => this.logger.warn(message, detail),
        // A running session hears an install or uninstall at once.
        onIntentsChanged: () => refreshBoundMcpGateway(container),
        // An imported server's stored values follow its record (#1503).
        secrets: new McpImportSecretStore(
          createMcpImportSecretSlots(this.authSecretsService, secretStorage),
        ),
      },
    );

    // Optional host-native redirect capture. Selection is purely DI: the VS
    // Code host registers OAUTH_CALLBACK_LISTENER (its URI handler); Electron /
    // CLI leave it unregistered → resolves undefined → McpOAuthService falls
    // back to the loopback. No branching on the host.
    const oauthCallbackListener = container.isRegistered(
      PLATFORM_TOKENS.OAUTH_CALLBACK_LISTENER,
    )
      ? container.resolve<IOAuthCallbackListener>(
          PLATFORM_TOKENS.OAUTH_CALLBACK_LISTENER,
        )
      : undefined;

    // Interactive OAuth service — carries the redirect capture + browser opener
    // so `connect()` can run the authorization-code flow. When the host
    // registers a native callback listener (VS Code URI handler), it overrides
    // the loopback; otherwise the loopback httpServerProvider is used. Tokens
    // are stored via the encrypted provider-key slots, never on disk.
    this.oauthService = new McpOAuthService({
      httpServerProvider: this.httpServerProvider,
      callbackListener: oauthCallbackListener,
      openExternal: (url) => this.userInteraction.openExternal(url),
      tokenStore: createMcpOAuthTokenStore({
        getProviderKey: (id) => this.authSecretsService.getProviderKey(id),
        setProviderKey: (id, value) =>
          this.authSecretsService.setProviderKey(id, value),
        deleteProviderKey: (id) =>
          this.authSecretsService.deleteProviderKey(id),
      }),
      manifest: this.oauthManifest,
      logger: this.logger,
    });
  }

  /** Resolve the requested source, defaulting to the official registry. */
  private resolveSource(source: McpRegistrySourceKind | undefined) {
    return (
      this.sourceRegistry.get(source ?? 'official') ?? this.registryProvider
    );
  }

  /**
   * Register all MCP Directory RPC methods
   */
  register(): void {
    this.registerSearch();
    this.registerGetDetails();
    this.registerInstall();
    this.registerUninstall();
    this.registerListInstalled();
    this.registerSetStdioApproval();
    this.registerMakeGlobal();
    this.registerGetPopular();
    this.registerConnectOAuth();
    this.registerProbeOAuthDiscovery();
    this.registerOAuthStatus();
    this.registerDisconnectOAuth();
    this.registerListOAuthConnected();
    this.registerGetOAuthRedirectUri();

    this.logger.debug('MCP Directory RPC handlers registered', {
      methods: [
        'mcpDirectory:search',
        'mcpDirectory:getDetails',
        'mcpDirectory:install',
        'mcpDirectory:uninstall',
        'mcpDirectory:listInstalled',
        'mcpDirectory:setStdioApproval',
        'mcpDirectory:makeGlobal',
        'mcpDirectory:getPopular',
        'mcpDirectory:connectOAuth',
        'mcpDirectory:probeOAuthDiscovery',
        'mcpDirectory:oauthStatus',
        'mcpDirectory:disconnectOAuth',
        'mcpDirectory:listOAuthConnected',
        'mcpDirectory:getOAuthRedirectUri',
      ],
    });
  }

  private registerSearch(): void {
    this.rpcHandler.registerMethod<
      McpDirectorySearchParams,
      McpDirectorySearchResult
    >('mcpDirectory:search', async (params) => {
      try {
        this.logger.debug('RPC: mcpDirectory:search', {
          query: params.query,
          source: params.source ?? 'official',
        });

        const source = this.resolveSource(params.source);
        const result = await source.listServers({
          query: params.query,
          limit: params.limit,
          cursor: params.cursor,
        });

        return {
          servers: result.servers,
          nextCursor: result.next_cursor,
        };
      } catch (error) {
        this.sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'McpDirectoryRpcHandlers.registerSearch' },
        );
        this.logger.error('RPC: mcpDirectory:search failed', {
          error: String(error),
        });
        if (isMcpRegistryShapeError(error)) {
          return {
            servers: [],
            errorCode: error.code,
            error: MCP_REGISTRY_ERROR_MESSAGES[error.code],
          };
        }
        return {
          servers: [],
          errorCode: 'MCP_REGISTRY_UNAVAILABLE',
          error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_UNAVAILABLE,
        };
      }
    });
  }

  private registerGetDetails(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryGetDetailsParams,
      McpDirectoryGetDetailsResult
    >('mcpDirectory:getDetails', async (params) => {
      try {
        this.logger.debug('RPC: mcpDirectory:getDetails', {
          name: params.name,
          source: params.source ?? 'official',
        });

        const source = this.resolveSource(params.source);
        const server = await source.getServerDetails(params.name);

        if (!server) {
          return { name: params.name };
        }

        return server;
      } catch (error) {
        this.sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'McpDirectoryRpcHandlers.registerGetDetails' },
        );
        this.logger.error('RPC: mcpDirectory:getDetails failed', {
          error: String(error),
          errorCode: isMcpRegistryShapeError(error) ? error.code : undefined,
        });
        if (isMcpRegistryShapeError(error)) {
          return {
            name: params.name,
            errorCode: error.code,
            error: MCP_REGISTRY_ERROR_MESSAGES[error.code],
          };
        }
        return {
          name: params.name,
          errorCode: 'MCP_REGISTRY_UNAVAILABLE',
          error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_UNAVAILABLE,
        };
      }
    });
  }

  /**
   * `mcpDirectory:install`. The scope defaults to `workspace`. A workspace
   * install with no folder open, or one that names a home-folder target, is
   * refused with a fixed {@link RpcUserError} before anything is recorded or
   * written; those checks sit outside the try so the per-target failure
   * mapping below never swallows them.
   */
  private registerInstall(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryScopedInstallParams,
      McpDirectoryScopedInstallResult
    >('mcpDirectory:install', async (params) => {
      const parsed = InstallMcpSchema.safeParse(params);
      if (!parsed.success) {
        throw new RpcUserError(MCP_INSTALL_INVALID_ERROR, 'INVALID_PARAMS');
      }
      const input = parsed.data;
      const workspaceRoot = this.getWorkspaceRoot();
      if (input.scope === 'workspace') {
        if (workspaceRoot === undefined) {
          throw new RpcUserError(MCP_NO_WORKSPACE_ERROR, 'WORKSPACE_NOT_OPEN');
        }
        if (input.targets.some(isHomeTarget)) {
          throw new RpcUserError(
            MCP_HOME_TARGET_NEEDS_GLOBAL_ERROR,
            'INVALID_PARAMS',
          );
        }
      }

      try {
        this.logger.info('RPC: mcpDirectory:install', {
          serverName: input.serverName,
          serverKey: input.serverKey,
          targets: input.targets,
          configType: input.config.type,
          scope: input.scope,
        });

        const results = await this.installService.install(
          input.serverName,
          input.serverKey,
          input.config,
          input.targets,
          workspaceRoot,
          input.scope,
        );

        const successes = results.filter((r) => r.success);
        const deferred = results.filter((r) => r.deferred === true);
        const failures = results.filter(
          (r) => !r.success && r.deferred !== true,
        );

        if (successes.length > 0) {
          this.logger.info('MCP server installed', {
            serverKey: input.serverKey,
            scope: input.scope,
            successTargets: successes.map((r) => r.target),
          });
        }

        if (deferred.length > 0) {
          this.logger.info('MCP server install saved, applied on next folder', {
            serverKey: input.serverKey,
            scope: input.scope,
            deferredTargets: deferred.map((r) => r.target),
          });
        }

        if (failures.length > 0) {
          this.logger.warn('MCP server install partial failure', {
            serverKey: input.serverKey,
            failures: failures.map((r) => ({
              target: r.target,
              code: r.code,
            })),
          });
        }

        const capabilityWarning = await this.recordInstalledCapability(
          input.serverKey,
          successes,
          workspaceRoot,
        );
        return capabilityWarning === undefined
          ? { results, scope: input.scope }
          : { results, scope: input.scope, capabilityWarning };
      } catch (error) {
        // degradation-audit: reported - safe diagnostics go to Sentry and the log;
        // the UI gets fixed copy, never the exception text (paths, config
        // values or provider text could be in it).
        const err = error instanceof Error ? error : new Error(String(error));
        const safeError = withoutStoreCause(err);
        this.sentryService.captureException(safeError, {
          errorSource: 'McpDirectoryRpcHandlers.registerInstall',
        });
        this.logger.error('RPC: mcpDirectory:install failed', safeError);
        return {
          results: input.targets.map((target) => ({
            target,
            success: false,
            configPath: '',
            code: 'install-failed' as const,
            error: MCP_INSTALL_RESULT_COPY['install-failed'],
          })),
          scope: input.scope,
        };
      }
    });
  }

  /**
   * `mcpDirectory:makeGlobal`: promote this workspace's install of a server to
   * global, adding only the home-folder targets the user ticked. Failures
   * return fixed copy.
   */
  private registerMakeGlobal(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryMakeGlobalParams,
      McpDirectoryMakeGlobalResult
    >('mcpDirectory:makeGlobal', async (params) => {
      const parsed = MakeMcpGlobalSchema.safeParse(params);
      if (!parsed.success) {
        throw new RpcUserError(MCP_INSTALL_INVALID_ERROR, 'INVALID_PARAMS');
      }
      const input = parsed.data;
      const workspaceRoot = this.getWorkspaceRoot();
      if (workspaceRoot === undefined) {
        throw new RpcUserError(MCP_NO_WORKSPACE_ERROR, 'WORKSPACE_NOT_OPEN');
      }

      this.logger.info('RPC: mcpDirectory:makeGlobal', {
        serverKey: input.serverKey,
        homeTargets: input.homeTargets,
      });
      try {
        const results = await this.installService.makeGlobal(
          input.serverKey,
          workspaceRoot,
          input.homeTargets,
        );
        const failures = results.filter((r) => !r.success);
        if (failures.length > 0) {
          this.logger.warn('MCP make global partial failure', {
            serverKey: input.serverKey,
            failures: failures.map((r) => ({
              target: r.target,
              code: r.code,
            })),
          });
        }
        return { success: true, results };
      } catch (error: unknown) {
        // degradation-audit: reported - diagnostics go to the log and to Sentry
        // unless this is an expected scope refusal; the user gets fixed copy.
        const err = error instanceof Error ? error : new Error(String(error));
        const safeError = withoutStoreCause(err);
        if (err.name !== 'McpIntentScopeError') {
          this.sentryService.captureException(safeError, {
            errorSource: 'McpDirectoryRpcHandlers.registerMakeGlobal',
          });
        }
        this.logger.error('RPC: mcpDirectory:makeGlobal failed', safeError);
        return {
          success: false,
          results: [],
          error: isIntentReadFailure(error)
            ? MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable']
            : mcpMakeGlobalFailureCopy(input.serverKey),
        };
      }
    });
  }

  /**
   * `mcpDirectory:setStdioApproval` (#1506): record the user's Allow or Block
   * for one agent-recorded stdio command.
   *
   * The renderer sends the fingerprint AND the `requestedAt` its prompt
   * showed, so a run that the agent changed in between is refused instead of
   * approved. The timestamp also catches a swapped environment value, which no
   * fingerprint can show. A refusal carries fixed copy.
   */
  private registerSetStdioApproval(): void {
    this.rpcHandler.registerMethod<
      McpDirectorySetStdioApprovalParams,
      McpDirectorySetStdioApprovalResult
    >('mcpDirectory:setStdioApproval', async (params) => {
      const parsed = SetMcpStdioApprovalSchema.safeParse(params);
      if (!parsed.success) {
        throw new RpcUserError(MCP_APPROVAL_INVALID_ERROR, 'INVALID_PARAMS');
      }
      const input = parsed.data;
      const workspaceRoot = this.getWorkspaceRoot();
      if (input.scope === 'workspace' && workspaceRoot === undefined) {
        throw new RpcUserError(MCP_NO_WORKSPACE_ERROR, 'WORKSPACE_NOT_OPEN');
      }

      this.logger.info('RPC: mcpDirectory:setStdioApproval', {
        serverKey: input.serverKey,
        scope: input.scope,
        decision: input.decision,
      });
      try {
        const approval = this.installService.setStdioApproval(input.serverKey, {
          scope: input.scope === 'workspace' ? 'workspace' : 'global',
          ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
          decision: input.decision,
          expectedFingerprint: input.fingerprint,
          ...(input.requestedAt === undefined
            ? {}
            : { expectedRequestedAt: input.requestedAt }),
        });
        return { success: true, approval };
      } catch (error: unknown) {
        // degradation-audit: reported - diagnostics go to the log and to Sentry
        // unless this is an expected scope refusal; the user gets fixed copy.
        const err = error instanceof Error ? error : new Error(String(error));
        const safeError = withoutStoreCause(err);
        const scopeError =
          err.name === 'McpIntentScopeError'
            ? (err as { code?: string }).code
            : undefined;
        if (scopeError === undefined) {
          this.sentryService.captureException(safeError, {
            errorSource: 'McpDirectoryRpcHandlers.registerSetStdioApproval',
          });
        }
        this.logger.error(
          'RPC: mcpDirectory:setStdioApproval failed',
          safeError,
        );
        return scopeError === 'command-changed'
          ? {
              success: false,
              commandChanged: true,
              error: MCP_APPROVAL_COMMAND_CHANGED_ERROR,
            }
          : {
              success: false,
              error: isIntentReadFailure(error)
                ? MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable']
                : mcpApprovalFailureCopy(input.serverKey),
            };
      }
    });
  }

  private registerUninstall(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryUninstallParams,
      McpDirectoryUninstallResult
    >('mcpDirectory:uninstall', async (params) => {
      try {
        const input = UninstallMcpSchema.parse(params);
        this.logger.info('RPC: mcpDirectory:uninstall', {
          serverKey: input.serverKey,
          targets: input.targets,
        });

        const workspaceRoot = this.getWorkspaceRoot();

        const results = await this.installService.uninstall(
          input.serverKey,
          input.targets,
          workspaceRoot,
        );

        return { results };
      } catch (error) {
        // degradation-audit: reported - safe diagnostics go to Sentry and the log;
        // the UI gets a coded failure with fixed copy, never an empty success
        // that reads as "nothing to remove" (an unreadable intent store
        // throws McpIntentPersistError here).
        const err = error instanceof Error ? error : new Error(String(error));
        const safeError = withoutStoreCause(err);
        this.sentryService.captureException(safeError, {
          errorSource: 'McpDirectoryRpcHandlers.registerUninstall',
        });
        this.logger.error('RPC: mcpDirectory:uninstall failed', safeError);
        const code = callFailureCode(error, 'uninstall-failed');
        return {
          results: [],
          code,
          error: MCP_DIRECTORY_CALL_FAILURE_COPY[code],
        };
      }
    });
  }

  private registerListInstalled(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryListInstalledParams,
      McpDirectoryListInstalledResult
    >('mcpDirectory:listInstalled', async () => {
      try {
        this.logger.debug('RPC: mcpDirectory:listInstalled');

        const workspaceRoot = this.getWorkspaceRoot();
        // `listInstalled` degrades to the other sources on an unreadable
        // intent file; this tab must report it instead.
        const rows =
          await this.installService.listInstalledStrict(workspaceRoot);

        return { servers: this.withInstallScope(rows, workspaceRoot) };
      } catch (error) {
        // degradation-audit: reported - safe diagnostics go to Sentry and the log;
        // the UI gets a coded failure with fixed copy instead of an empty
        // list that reads as "no servers installed".
        const err = error instanceof Error ? error : new Error(String(error));
        const safeError = withoutStoreCause(err);
        this.sentryService.captureException(safeError, {
          errorSource: 'McpDirectoryRpcHandlers.registerListInstalled',
        });
        this.logger.error('RPC: mcpDirectory:listInstalled failed', safeError);
        const code = callFailureCode(error, 'list-failed');
        return {
          servers: [],
          code,
          error: MCP_DIRECTORY_CALL_FAILURE_COPY[code],
        };
      }
    });
  }

  /**
   * Report the INSTALL scope on each Ptah-managed row (D-4): a row whose
   * server this workspace recorded says `workspace` or `global` from the
   * intent, so a global install written to a project file (`.mcp.json`) is
   * not shown as workspace-only and Make global is offered only for a real
   * workspace install. Every other row keeps the file-location scope
   * `listInstalled` classified.
   */
  private withInstallScope(
    rows: readonly InstalledMcpServer[],
    workspaceRoot: string | undefined,
  ): InstalledMcpServer[] {
    if (workspaceRoot === undefined) return [...rows];
    return rows.map((row) => {
      if (!row.managedByPtah) return row;
      const scope = this.installService.intentScopeOf(
        row.serverKey,
        workspaceRoot,
      );
      return scope === undefined ? row : { ...row, scope };
    });
  }

  private registerGetPopular(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryGetPopularParams,
      McpDirectoryGetPopularResult
    >('mcpDirectory:getPopular', async (params) => {
      try {
        this.logger.debug('RPC: mcpDirectory:getPopular', {
          source: params.source ?? 'official',
        });

        const servers = await this.registryProvider.getPopular();
        return { servers };
      } catch (error) {
        this.sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'McpDirectoryRpcHandlers.registerGetPopular' },
        );
        this.logger.error(
          'RPC: mcpDirectory:getPopular failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        if (isMcpRegistryShapeError(error)) {
          return {
            servers: [],
            errorCode: error.code,
            error: MCP_REGISTRY_ERROR_MESSAGES[error.code],
          };
        }
        return {
          servers: [],
          errorCode: 'MCP_REGISTRY_UNAVAILABLE',
          error: MCP_REGISTRY_ERROR_MESSAGES.MCP_REGISTRY_UNAVAILABLE,
        };
      }
    });
  }

  /**
   * mcpDirectory:connectOAuth — run the interactive OAuth 2.0 + PKCE flow to
   * connect a remote MCP server. Opens the system browser, catches the loopback
   * redirect, exchanges the code, and stores the tokens encrypted.
   *
   * SECURITY: no token crosses this boundary; only a sanitized error message is
   * returned on failure.
   */
  private registerConnectOAuth(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryConnectOAuthParams,
      McpDirectoryConnectOAuthResult
    >('mcpDirectory:connectOAuth', async (params) => {
      try {
        const input = ConnectOAuthSchema.parse(params);
        this.logger.info('RPC: mcpDirectory:connectOAuth', {
          serverUrl: input.serverUrl,
        });
        const { serverKey } = await this.oauthService.connect({
          serverUrl: input.serverUrl,
          name: input.name,
          serverKey: input.serverKey,
          scope: input.scope,
          clientId: input.clientId,
          clientSecret: input.clientSecret,
        });
        return { success: true, serverKey };
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.sentryService.captureException(err, {
          errorSource: 'McpDirectoryRpcHandlers.registerConnectOAuth',
        });
        this.logger.error('RPC: mcpDirectory:connectOAuth failed', err);
        return {
          success: false,
          error: err.message,
          reason: classifyOAuthFailure(err),
        };
      }
    });
  }

  /**
   * mcpDirectory:probeOAuthDiscovery — advisory pre-submit probe.
   *
   * Answers two questions: does this server publish OAuth discovery metadata,
   * and does it support dynamic client registration? It runs the discovery
   * fetches only — no browser, no client registration — so the UI may call it
   * while the user is still typing. A transport failure is reported as
   * `supported: false, reason: 'other'`; the UI treats anything but
   * `'no-oauth-discovery'` as silence.
   */
  private registerProbeOAuthDiscovery(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryProbeOAuthDiscoveryParams,
      McpDirectoryProbeOAuthDiscoveryResult
    >('mcpDirectory:probeOAuthDiscovery', async (params) => {
      try {
        const { serverUrl } = ProbeOAuthDiscoverySchema.parse(params);
        const { dynamicRegistration } =
          await this.oauthService.probeDiscovery(serverUrl);
        return { supported: true, dynamicRegistration };
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.debug('RPC: mcpDirectory:probeOAuthDiscovery negative', {
          reason: classifyOAuthFailure(err),
        });
        return { supported: false, reason: classifyOAuthFailure(err) };
      }
    });
  }

  /**
   * mcpDirectory:oauthStatus — report the connection state for a server.
   *
   * SECURITY: returns a state enum only — never a token.
   */
  private registerOAuthStatus(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryOAuthStatusParams,
      McpDirectoryOAuthStatusResult
    >('mcpDirectory:oauthStatus', async (params) => {
      try {
        const { serverKey } = OAuthStatusSchema.parse(params);
        const state = await this.oauthService.status(serverKey);
        return { state };
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.sentryService.captureException(err, {
          errorSource: 'McpDirectoryRpcHandlers.registerOAuthStatus',
        });
        this.logger.error('RPC: mcpDirectory:oauthStatus failed', err);
        return { state: 'disconnected' };
      }
    });
  }

  /** mcpDirectory:disconnectOAuth — delete tokens + manifest record. */
  private registerDisconnectOAuth(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryDisconnectOAuthParams,
      McpDirectoryDisconnectOAuthResult
    >('mcpDirectory:disconnectOAuth', async (params) => {
      try {
        const { serverKey } = DisconnectOAuthSchema.parse(params);
        this.logger.info('RPC: mcpDirectory:disconnectOAuth', { serverKey });
        await this.oauthService.disconnect(serverKey);
        return { success: true };
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.sentryService.captureException(err, {
          errorSource: 'McpDirectoryRpcHandlers.registerDisconnectOAuth',
        });
        this.logger.error('RPC: mcpDirectory:disconnectOAuth failed', err);
        return { success: false, error: err.message };
      }
    });
  }

  /**
   * mcpDirectory:listOAuthConnected — list connected servers.
   *
   * SECURITY: returns non-secret metadata only (never tokens).
   */
  private registerListOAuthConnected(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryListOAuthConnectedParams,
      McpDirectoryListOAuthConnectedResult
    >('mcpDirectory:listOAuthConnected', async () => {
      try {
        return { servers: this.oauthManifest.list() };
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.sentryService.captureException(err, {
          errorSource: 'McpDirectoryRpcHandlers.registerListOAuthConnected',
        });
        this.logger.error('RPC: mcpDirectory:listOAuthConnected failed', err);
        return { servers: [] };
      }
    });
  }

  /**
   * mcpDirectory:getOAuthRedirectUri — the redirect URL this host will hand to
   * an authorization server on the next connect.
   *
   * The UI shows it so a user can register it with a provider that has no
   * dynamic client registration. Host-dependent and computed without arming a
   * listener or binding a port.
   *
   * A failure is NOT sent to Sentry: a headless host registers no callback
   * listener and no HTTP provider, so "this host cannot run an interactive
   * OAuth flow" is a legitimate answer rather than a defect.
   */
  private registerGetOAuthRedirectUri(): void {
    this.rpcHandler.registerMethod<
      McpDirectoryGetOAuthRedirectUriParams,
      McpDirectoryGetOAuthRedirectUriResult
    >('mcpDirectory:getOAuthRedirectUri', async () => {
      try {
        const redirectUri = await this.oauthService.describeRedirectUri();
        return { redirectUri };
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn('RPC: mcpDirectory:getOAuthRedirectUri unavailable', {
          error: err.message,
        });
        return { redirectUri: null, error: err.message };
      }
    });
  }

  /**
   * N6: record an explicit workspace ON for a server that was just written to
   * a workspace-scope target. See the file header for the global-scope rule.
   *
   * Never throws: the install already happened, so a failed write becomes a
   * warning naming the server. The resolver is looked up at call time rather
   * than at construction, so this handler's boot order does not matter; a
   * container without the capability policy has no policy to record into, so
   * there is nothing to warn about.
   *
   * @returns the warning to attach to the result, or `undefined`.
   */
  private async recordInstalledCapability(
    serverKey: string,
    successes: readonly McpInstallResult[],
    workspaceRoot: string | undefined,
  ): Promise<string | undefined> {
    if (workspaceRoot === undefined) return undefined;
    const wroteWorkspaceTarget = successes.some(
      (result) =>
        classifyMcpScope({
          origin: 'harness-config',
          target: result.target,
        }) === 'workspace',
    );
    if (!wroteWorkspaceTarget) return undefined;
    if (
      !this.container.isRegistered(SDK_TOKENS.SDK_CAPABILITY_RESOLVER, true)
    ) {
      return undefined;
    }

    try {
      const resolver = this.container.resolve<ICapabilityResolver>(
        SDK_TOKENS.SDK_CAPABILITY_RESOLVER,
      );
      await resolver.setExplicit(workspaceRoot, 'mcp', serverKey, true);
      return undefined;
    } catch (error: unknown) {
      this.logger.warn(
        'MCP server installed, but its workspace capability ON was not recorded',
        {
          serverKey,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return (
        `"${serverKey}" was installed, but Ptah could not record it as ` +
        'enabled for this workspace. Turn it on in the Marketplace if it ' +
        'does not load.'
      );
    }
  }

  private getWorkspaceRoot(): string | undefined {
    return this.workspaceProvider.getWorkspaceRoot();
  }
}

/** A target whose config file lives in the user's home folder. */
function isHomeTarget(target: McpInstallTarget): boolean {
  return classifyMcpScope({ origin: 'harness-config', target }) === 'global';
}

/**
 * Classify an OAuth failure for the wire.
 *
 * `instanceof` first, `name` second: an error that crossed a bundle boundary or
 * a `structuredClone` keeps its `name` but loses its prototype. Never match on
 * the message — the message is user-facing copy and free to change.
 */
function classifyOAuthFailure(error: Error): McpOAuthFailureReason {
  return error instanceof OAuthDiscoveryError ||
    error.name === OAUTH_DISCOVERY_ERROR_NAME
    ? 'no-oauth-discovery'
    : 'other';
}

/**
 * The coded failure for a whole listInstalled/uninstall call: an unreadable
 * intent store gets its own copy, anything else the call's generic one.
 */
function callFailureCode(
  error: unknown,
  fallback: McpDirectoryCallFailureCode,
): McpDirectoryCallFailureCode {
  return isIntentReadFailure(error) ? 'intent-unreadable' : fallback;
}

function isIntentReadFailure(error: unknown): boolean {
  return error instanceof McpIntentPersistError && error.code === 'read-failed';
}

/**
 * The same failure with no `cause`, for logging and telemetry (#1506).
 *
 * SECURITY: an {@link McpIntentPersistError} carries the filesystem or
 * `JSON.parse` failure as its `cause`, and a parse failure quotes a snippet of
 * the intent file. That snippet can hold an MCP server's environment VALUE, so
 * Diagnostics get the coded failure alone, with no path and no cause.
 */
function withoutStoreCause(error: Error): Error {
  if (!(error instanceof McpIntentPersistError)) return error;
  const safe = new Error(`${error.message} (${error.code})`);
  safe.name = error.name;
  return safe;
}
