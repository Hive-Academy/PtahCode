/**
 * MCP import RPC handlers (GitHub issue #1503).
 *
 * The two methods of the "Import from your CLIs" section:
 * - `mcpDirectory:scanImportSources` reads the MCP config files of the user's
 *   CLIs and reports what could be imported (read only, values masked);
 * - `mcpDirectory:importCliServers` records the ticked servers as Ptah install
 *   intents, in the chosen scope, moving literal credentials into the
 *   encrypted secret store.
 *
 * Kept apart from {@link McpDirectoryRpcHandlers}, which serves the registry,
 * OAuth and installed-server surface: this is its own sub-domain with its own
 * collaborators (a scanner and an import service), and that file is already the
 * largest handler in the library.
 *
 * No native CLI config is written by either method: the scanner only reads,
 * and the import writes `~/.ptah/mcp-installed.json` and the secret store.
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
import {
  PLATFORM_TOKENS,
  PROVIDER_KEY_SECRET_PREFIX,
} from '@ptah-extension/platform-core';
import type {
  ISecretStorage,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  McpImportSecretStore,
  McpImportService,
  McpInstallService,
  refreshBoundMcpGateway,
  type McpImportSecretSlots,
} from '@ptah-extension/cli-agent-runtime';
import { McpIntentStore } from '@ptah-extension/harness-sync';
import {
  MCP_IMPORT_CALL_FAILURE_COPY,
  MCP_IMPORT_ENTRY_FAILURE_COPY,
  type McpImportScanParams,
  type McpImportScanResult,
  type McpImportServersParams,
  type McpImportServersResult,
  type RpcMethodName,
} from '@ptah-extension/shared';
import { ImportCliServersSchema } from './mcp-directory-rpc.schema';

@injectable()
export class McpDirectoryImportRpcHandlers {
  static readonly METHODS = [
    'mcpDirectory:scanImportSources',
    'mcpDirectory:importCliServers',
  ] as const satisfies readonly RpcMethodName[];

  private readonly importService: McpImportService;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecretsService: IAuthSecretsService,
    @inject(PLATFORM_TOKENS.SECRET_STORAGE)
    private readonly secretStorage: ISecretStorage,
    @inject(PLATFORM_TOKENS.DI_CONTAINER)
    private readonly container: DependencyContainer,
  ) {
    // One store for the import and the read-only inventory the duplicate badge
    // comes from, so they cannot disagree about what Ptah has.
    const intents = new McpIntentStore();
    const inventory = new McpInstallService(null, intents, {
      warn: (message, detail) => this.logger.warn(message, detail),
    });
    this.importService = new McpImportService({
      intents,
      secrets: new McpImportSecretStore(this.importSecretSlots()),
      // The workspace is read per call, not captured here.
      declarations: async () =>
        (await inventory.listDeclarations(this.getWorkspaceRoot()))
          .declarations,
      // A running session hears an import at once, like an install.
      onIntentsChanged: () => refreshBoundMcpGateway(this.container),
      warn: (message, detail) => this.logger.warn(message, detail),
    });
  }

  /** Register both import RPC methods. */
  register(): void {
    this.registerScanImportSources();
    this.registerImportCliServers();
    this.logger.debug('MCP import RPC handlers registered', {
      methods: [...McpDirectoryImportRpcHandlers.METHODS],
    });
  }

  /**
   * The encrypted slots the import writes through.
   *
   * A write prefers `storeProtected`, which rechecks the backend at write time
   * and refuses rather than falling back to plaintext when the OS encryption is
   * unavailable. Only a host whose secret storage does not offer it falls back
   * to the ordinary provider-key write every other secret of the app uses
   * today. Reads and deletes stay on the auth service: both address the same
   * underlying key.
   */
  private importSecretSlots(): McpImportSecretSlots {
    const storage = this.secretStorage;
    return {
      getProviderKey: (id) => this.authSecretsService.getProviderKey(id),
      setProviderKey: async (id, value) => {
        const storeProtected = storage.storeProtected?.bind(storage);
        if (storeProtected === undefined) {
          await this.authSecretsService.setProviderKey(id, value);
          return;
        }
        // AuthSecretsService prefixes every provider key; writing the same
        // slot directly keeps its reader working.
        await storeProtected(`${PROVIDER_KEY_SECRET_PREFIX}${id}`, value);
      },
      deleteProviderKey: (id) => this.authSecretsService.deleteProviderKey(id),
    };
  }

  /**
   * Read the CLIs' MCP config files and report what could be imported.
   *
   * Read only, and every secret VALUE is masked before it crosses the
   * boundary. A failure returns fixed copy with an empty list, never the
   * exception's text (a path or a config value could be in it).
   */
  private registerScanImportSources(): void {
    this.rpcHandler.registerMethod<McpImportScanParams, McpImportScanResult>(
      'mcpDirectory:scanImportSources',
      async () => {
        try {
          this.logger.debug('RPC: mcpDirectory:scanImportSources');
          return await this.importService.scan(this.getWorkspaceRoot() ?? '');
        } catch (error: unknown) {
          // degradation-audit: reported - diagnostics go to the log and to
          // Sentry; the UI gets fixed copy.
          const err = error instanceof Error ? error : new Error(String(error));
          this.sentryService.captureException(err, {
            errorSource:
              'McpDirectoryImportRpcHandlers.registerScanImportSources',
          });
          this.logger.error('RPC: mcpDirectory:scanImportSources failed', err);
          return {
            sources: [],
            servers: [],
            empty: true,
            error: MCP_IMPORT_CALL_FAILURE_COPY.scanFailed,
          };
        }
      },
    );
  }

  /**
   * Record the ticked servers as Ptah intents, in the chosen scope.
   *
   * The renderer sends candidate ids only; the service re-reads the files and
   * refuses an id whose definition changed after the scan (`changed`). This handler
   * is the user's surface (`provenance: 'user'` in the service), which is why
   * an imported stdio command is served at once instead of waiting for the
   * approval an agent-recorded one needs.
   */
  private registerImportCliServers(): void {
    this.rpcHandler.registerMethod<
      McpImportServersParams,
      McpImportServersResult
    >('mcpDirectory:importCliServers', async (params) => {
      const parsed = ImportCliServersSchema.safeParse(params);
      if (!parsed.success) {
        throw new RpcUserError(
          MCP_IMPORT_CALL_FAILURE_COPY.invalidParams,
          'INVALID_PARAMS',
        );
      }
      const input = parsed.data;
      const workspaceRoot = this.getWorkspaceRoot();
      if (input.scope === 'workspace' && workspaceRoot === undefined) {
        throw new RpcUserError(
          MCP_IMPORT_CALL_FAILURE_COPY.noWorkspace,
          'WORKSPACE_NOT_OPEN',
        );
      }
      try {
        const result = await this.importService.import(
          { ids: input.ids, scope: input.scope },
          workspaceRoot ?? '',
        );
        this.logger.info('RPC: mcpDirectory:importCliServers', {
          scope: input.scope,
          imported: result.imported,
          updated: result.updated,
          unchanged: result.unchanged,
          failed: result.failed,
          changed: result.changed ?? 0,
        });
        return result;
      } catch (error: unknown) {
        // degradation-audit: reported - diagnostics go to the log and to
        // Sentry; the UI gets fixed copy.
        const err = error instanceof Error ? error : new Error(String(error));
        this.sentryService.captureException(err, {
          errorSource: 'McpDirectoryImportRpcHandlers.registerImportCliServers',
        });
        this.logger.error('RPC: mcpDirectory:importCliServers failed', err);
        // The service reports a failure per entry and only throws before the
        // first one, so nothing was imported and every entry failed.
        const ids = [...new Set(input.ids)];
        return {
          results: ids.map((id) => ({
            id,
            serverKey: '',
            status: 'failed' as const,
            error: MCP_IMPORT_ENTRY_FAILURE_COPY,
          })),
          imported: 0,
          updated: 0,
          unchanged: 0,
          failed: ids.length,
          changed: 0,
        };
      }
    });
  }

  private getWorkspaceRoot(): string | undefined {
    return this.workspaceProvider.getWorkspaceRoot();
  }
}
