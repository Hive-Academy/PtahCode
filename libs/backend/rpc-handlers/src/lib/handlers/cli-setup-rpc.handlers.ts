/**
 * Guided CLI install and sign-in RPC handler (TASK_2026_2421).
 *
 *   - `agent:installCli`         — run the provider's native installer
 *   - `agent:cancelCliInstall`   — stop it (whole process tree)
 *   - `agent:getCliInstallState` — the last install state, for a remounted view
 *   - `agent:openCliSignIn`      — open a terminal running the provider's CLI
 *
 * Every method takes exactly `{ providerId }`, validated against the catalog's
 * id enum; the installer and the program come from `CLI_SETUP_CATALOG` and
 * detection, never from the renderer. Every install state change is pushed as
 * `agent:cliInstallProgress`.
 *
 * Host gating is data: the manifest entry requires `cliSetup`, which only the
 * Electron profile enables (it is also the only host that binds the runner and
 * the launcher).
 */
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { RpcUserError, TOKENS } from '@ptah-extension/vscode-core';
import type {
  Logger,
  RpcHandler,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type CliInstallRunner,
  type CliSignInLauncher,
} from '@ptah-extension/cli-agent-runtime';
import {
  CLI_SETUP_PROVIDER_IDS,
  MESSAGE_TYPES,
  type CliInstallCancelResult,
  type CliInstallStartResult,
  type CliInstallState,
  type CliInstallStateResult,
  type CliSetupProviderId,
  type CliSetupProviderParams,
  type CliSignInOpenResult,
  type RpcMethodName,
} from '@ptah-extension/shared';
import { AuthRpcHandlers } from './auth-rpc.handlers';

/** The only accepted params shape: one known provider id, nothing else. */
export const CliSetupParamsSchema = z
  .object({ providerId: z.enum(CLI_SETUP_PROVIDER_IDS) })
  .strict();

@injectable()
export class CliSetupRpcHandlers {
  static readonly METHODS = [
    'agent:installCli',
    'agent:cancelCliInstall',
    'agent:getCliInstallState',
    'agent:openCliSignIn',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(CLI_AGENT_RUNTIME_TOKENS.CLI_INSTALL_RUNNER)
    private readonly runner: CliInstallRunner,
    @inject(CLI_AGENT_RUNTIME_TOKENS.CLI_SIGN_IN_LAUNCHER)
    private readonly launcher: CliSignInLauncher,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManager,
    @inject(AuthRpcHandlers) private readonly authHandlers: AuthRpcHandlers,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<CliSetupProviderParams, CliInstallStartResult>(
      'agent:installCli',
      async (params: unknown) => this.install(this.parse('agent:installCli', params)),
    );
    this.rpcHandler.registerMethod<CliSetupProviderParams, CliInstallCancelResult>(
      'agent:cancelCliInstall',
      async (params: unknown) => ({
        cancelled: await this.runner.cancel(this.parse('agent:cancelCliInstall', params)),
      }),
    );
    this.rpcHandler.registerMethod<CliSetupProviderParams, CliInstallStateResult>(
      'agent:getCliInstallState',
      async (params: unknown) => ({
        state: this.runner.getState(this.parse('agent:getCliInstallState', params)),
      }),
    );
    this.rpcHandler.registerMethod<CliSetupProviderParams, CliSignInOpenResult>(
      'agent:openCliSignIn',
      async (params: unknown) => this.openSignIn(this.parse('agent:openCliSignIn', params)),
    );
  }

  private parse(method: string, params: unknown): CliSetupProviderId {
    const parsed = CliSetupParamsSchema.safeParse(params);
    if (!parsed.success) {
      throw new RpcUserError(
        `${method}: invalid params — expected { providerId } with a known provider id`,
        'INVALID_PARAMS',
      );
    }
    return parsed.data.providerId;
  }

  private async install(providerId: CliSetupProviderId): Promise<CliInstallStartResult> {
    try {
      return await this.runner.start(providerId, (state) => this.broadcast(state));
    } catch (error: unknown) {
      this.logger.error(
        `[cli-setup] install ${providerId} could not start`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return { ok: false, reason: 'unavailable' };
    }
  }

  private async openSignIn(providerId: CliSetupProviderId): Promise<CliSignInOpenResult> {
    try {
      return await this.launcher.open(providerId);
    } catch (error: unknown) {
      this.logger.error(
        `[cli-setup] sign-in ${providerId} failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return { ok: false, reason: 'launch-failed' };
    }
  }

  private broadcast(state: CliInstallState): void {
    // A finished install changes what `auth:getAuthStatus` reports (Claude
    // CLI presence, provider-session `installed`). Drop its 15 s cache and
    // the memoised Claude CLI probe before the renderer re-checks.
    if (state.status !== 'running') this.authHandlers.invalidateAuthStatusCache();
    void this.webviewManager
      .broadcastMessage(MESSAGE_TYPES.CLI_INSTALL_PROGRESS, state)
      .catch((error: unknown) => {
        // degradation-audit: reported — a missed push only delays the
        // renderer, which re-reads `agent:getCliInstallState` on mount.
        this.logger.warn(
          `[cli-setup] install ${state.providerId} progress broadcast failed`,
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  }
}
