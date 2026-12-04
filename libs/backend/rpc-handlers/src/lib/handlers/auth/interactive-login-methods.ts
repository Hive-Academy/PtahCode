import type {
  Logger,
  RpcHandler,
  SentryService,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import { RpcUserError } from '@ptah-extension/vscode-core';
import type {
  IPlatformCommands,
} from '@ptah-extension/platform-core';
import type { SdkAgentAdapter } from '@ptah-extension/agent-sdk';
import type {
  ICodexAuthService,
  ICodexLoginService,
  ProviderModelsService,
} from '@ptah-extension/auth-providers';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import type { AuthCodexLoginParams, AuthCodexLoginResponse, AuthCodexLoginCancelParams, AuthCodexLoginCancelResponse, CodexLoginState } from '@ptah-extension/shared';
import { asAuthCommandRunner } from '../auth-command-runner';
import { CodexLoginParamsSchema } from '../provider-account-rpc.schema';
import { CODEX_PROVIDER_ID } from './auth-provider-ids';
import { autoMapProviderTiers } from './provider-tier-auto-map';

export interface InteractiveLoginMethodsDeps {
  readonly logger: Logger;
  readonly rpcHandler: RpcHandler;
  readonly sentryService: SentryService;
  readonly sdkAdapter: SdkAgentAdapter;
  readonly providerModels: ProviderModelsService;
  readonly codexAuth: ICodexAuthService;
  readonly platformCommands: IPlatformCommands;
  readonly invalidateAuthStatusCache: () => void;
  readonly webviewManager?: WebviewManager;
  readonly codexLogin?: ICodexLoginService;
}

/**
 * Interactive Codex sign-in and cancellation.
 */
export class InteractiveLoginMethods {
  constructor(private readonly deps: InteractiveLoginMethodsDeps) {}

  /**
   * auth:codexLogin - Start an in-app login where available, or use the CLI runner.
   *
   * The runner branch remains the existing CLI/TUI behaviour.
   */
  registerCodexLogin(): void {
    const { logger, sentryService, sdkAdapter, codexAuth, platformCommands } =
      this.deps;
    this.deps.rpcHandler.registerMethod<AuthCodexLoginParams, AuthCodexLoginResponse>('auth:codexLogin', async (raw: unknown) => {
      const parsed = CodexLoginParamsSchema.safeParse(raw);
      if (!parsed.success) throw new RpcUserError('auth:codexLogin: invalid params', 'INVALID_PARAMS');
      if (this.deps.codexLogin) {
        try {
          const state = await this.deps.codexLogin.start({
            mode: parsed.data.mode ?? 'browser',
            restart: parsed.data.restart ?? false,
          }, (next) => this.onCodexStateChange(next));
          if (state.status === 'failed') return { success: false, error: this.codexErrorCopy(state), state };
          if (state.status === 'cancelled') return { success: false, state };
          return { success: true, state };
        } catch (error) {
          logger.error('RPC: auth:codexLogin failed', error instanceof Error ? new Error(error.name) : new Error('unknown'));
          sentryService.captureException(error instanceof Error ? error : new Error(String(error)),
            { errorSource: 'AuthRpcHandlers.registerCodexLogin' });
          return { success: false, error: 'Failed to start Codex login.' };
        }
      }
      const command = 'codex login --device-auth';
      const runner = asAuthCommandRunner(platformCommands);

      if (!runner) {
        return { success: false, error: 'Codex sign-in cannot run here. Run codex login in a terminal, then check again.' };
      }

      logger.info('RPC: auth:codexLogin - running command in-process');
      try {
        const result = await runner.runAuthCommand({
          provider: CODEX_PROVIDER_ID,
          name: 'Codex Login',
          command,
        });
        if (!result.success) {
          logger.warn(
            `RPC: auth:codexLogin failed (exit ${String(result.exitCode)})`,
          );
          return {
            success: false,
            error: result.error ?? 'codex login did not complete.',
          };
        }
        codexAuth.clearCache();
        // Invalidate the model catalog after an account change.
        this.deps.providerModels.clearCache('openai-codex');
        await sdkAdapter.reset();
        this.deps.invalidateAuthStatusCache();
        return { success: true };
      } catch (error) {
        logger.error(
          'RPC: auth:codexLogin failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'AuthRpcHandlers.registerCodexLogin' },
        );
        return { success: false, error: 'Failed to start Codex login.' };
      }
    });
  }

  registerCodexLoginCancel(): void {
    this.deps.rpcHandler.registerMethod<AuthCodexLoginCancelParams, AuthCodexLoginCancelResponse>(
      'auth:codexLoginCancel', async () => ({ cancelled: this.deps.codexLogin?.cancel() ?? false }),
    );
  }

  private onCodexStateChange(state: CodexLoginState): void {
    if (state.status === 'succeeded') {
      try {
        this.deps.codexAuth.clearCache();
        this.deps.providerModels.clearCache('openai-codex');
        void this.deps.sdkAdapter.reset().catch(() => {
          this.deps.logger.error('RPC: auth:codexLogin adapter reset failed');
        });
        this.deps.invalidateAuthStatusCache();
      } catch {
        this.deps.logger.error('RPC: auth:codexLogin cache refresh failed');
      }
    }
    void this.deps.webviewManager?.broadcastMessage(MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, state)
      .catch(() => this.deps.logger.warn('RPC: auth:codexLogin status broadcast failed'));
  }

  private codexErrorCopy(state: CodexLoginState): string {
    switch (state.errorCode) {
      case 'unavailable': return 'The Codex CLI is unavailable. Try again.';
      case 'spawn-failed': return 'Codex sign-in could not be started. Try again.';
      case 'exited': return 'Codex sign-in did not complete. Try again.';
      case 'timeout': return 'Codex sign-in timed out. Try again.';
      case 'no-credentials': return 'Codex sign-in finished, but no login was found. Try again.';
      default: return 'Failed to start Codex login.';
    }
  }

  /**
   * Broadcast a provider device code to every attached surface. Best-effort:
   * a missing webview manager or a rejected send must never fail the login.
   */
}
