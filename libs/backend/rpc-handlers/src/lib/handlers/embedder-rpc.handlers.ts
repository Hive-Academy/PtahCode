import { EmbeddingSettingsHandlers } from './embedding-settings.handlers';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  PERSISTENCE_TOKENS,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import type {
  EmbeddingProviderRouter,
  ReembedCoordinator,
} from '@ptah-extension/memory-curator';
import type { IAuthSecretsService } from '@ptah-extension/vscode-core';
/**
 * Embedder RPC Handlers.
 *
 * Surfaces two `embedder:*` methods backed by `EmbedderStatusService`
 * from `@ptah-extension/memory-curator`:
 *
 *   - embedder:status  → snapshot of ready/downloading/progress/error
 *   - embedder:retry   → resume a failed job or retry model loading
 *
 * A recovery surface, Electron-only (better-sqlite3 +
 * ONNX worker do not run in the VS Code extension host).
 *
 * Per architecture §7 the status handler MUST NOT throw — it always
 * returns a structured snapshot. The retry handler surfaces failures
 * via `ok: false` + sanitised message instead of throwing.
 */

import { injectable, inject } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import {
  MEMORY_TOKENS,
  EmbedderStatusService,
} from '@ptah-extension/memory-curator';
import { projectEmbedderStatus } from '@ptah-extension/shared';
import type {
  RpcMethodName,
  EmbedderStatusParams,
  EmbedderStatusResult,
  EmbedderStatusWire,
  EmbedderRetryParams,
  EmbedderRetryResult,
} from '@ptah-extension/shared';

@injectable()
export class EmbedderRpcHandlers {
  static readonly METHODS = [
    'embedder:settings',
    'embedder:configure',
    'embedder:key',
    'embedder:status',
    'embedder:retry',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(MEMORY_TOKENS.EMBEDDER_STATUS)
    private readonly embedderStatus: EmbedderStatusService,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    workspace?: IWorkspaceProvider,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION, { isOptional: true })
    connection?: SqliteConnectionService,
    @inject(MEMORY_TOKENS.EMBEDDING_ROUTER, { isOptional: true })
    router?: EmbeddingProviderRouter,
    @inject(MEMORY_TOKENS.REEMBED_COORDINATOR, { isOptional: true })
    coordinator?: ReembedCoordinator,
    @inject(TOKENS.AUTH_SECRETS_SERVICE, { isOptional: true })
    secrets?: IAuthSecretsService,
  ) {
    this.settings = new EmbeddingSettingsHandlers(
      workspace,
      connection,
      router,
      coordinator,
      secrets,
    );
  }
  private readonly settings: EmbeddingSettingsHandlers;

  register(): void {
    this.settings.register(this.rpcHandler);
    this.rpcHandler.registerMethod<EmbedderStatusParams, EmbedderStatusResult>(
      'embedder:status',
      () => this.handleStatus(),
    );
    this.rpcHandler.registerMethod<EmbedderRetryParams, EmbedderRetryResult>(
      'embedder:retry',
      () => this.handleRetry(),
    );
    this.logger.info('[embedder] RPC handlers registered');
  }

  private readStatus(): EmbedderStatusWire {
    try {
      return projectEmbedderStatus(this.embedderStatus.getStatus());
    } catch {
      this.logger.warn('[embedder] Status unavailable.');
      return {
        ready: false,
        downloading: false,
        error: { message: 'Model status is unavailable.' },
      };
    }
  }

  private async handleStatus(): Promise<EmbedderStatusResult> {
    return { status: this.readStatus() };
  }

  private async handleRetry(): Promise<EmbedderRetryResult> {
    const resume = this.readStatus().reembed?.stage === 'failed';
    const workspace = this.settings.retry();
    try {
      await this.embedderStatus.retry();
      const status = this.readStatus();
      const ok =
        workspace ||
        (resume
          ? !!status.reembed && status.reembed.stage !== 'failed'
          : status.ready);
      return {
        ok,
        status,
        message: workspace
          ? 'Workspace indexing resumed.'
          : ok
            ? resume
              ? 'Indexing resumed.'
              : 'The model is ready.'
            : 'The retry failed.',
      };
    } catch {
      this.logger.warn('[embedder] Retry failed.');
      return {
        ok: workspace,
        status: this.readStatus(),
        message: workspace
          ? 'Workspace indexing resumed.'
          : 'The retry failed.',
      };
    }
  }
}
