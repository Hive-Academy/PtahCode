import type {
  Logger,
  RpcHandler,
  SentryService,
  WebviewManager,
} from '@ptah-extension/vscode-core';
import { resolveCodexHome } from '@ptah-extension/codex-runtime';
import type { AuthStatusCache } from './auth-status-cache';
import type { IPlatformCommands } from '@ptah-extension/platform-core';
import type { SdkAgentAdapter } from '@ptah-extension/agent-sdk';
import type {
  CodexHomeAuthService,
  ICodexAuthService,
  ICodexLoginService,
  ProviderModelsService,
} from '@ptah-extension/auth-providers';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import type {
  AuthCodexLoginParams,
  AuthCodexLoginResponse,
  AuthCodexLoginCancelParams,
  AuthCodexLoginCancelResponse,
  CodexLoginState,
} from '@ptah-extension/shared';
import { asAuthCommandRunner } from '../auth-command-runner';
import { CodexLoginParamsSchema } from '../provider-account-rpc.schema';
import { CODEX_PROVIDER_ID } from './auth-provider-ids';

// CodexLoginService's ten-minute CLI timeout plus time for process cleanup.
const LOGIN_DEADLINE_MS = 10 * 60_000 + 30_000;

export interface InteractiveLoginMethodsDeps {
  readonly logger: Logger;
  readonly rpcHandler: RpcHandler;
  readonly sentryService: SentryService;
  readonly sdkAdapter: SdkAgentAdapter;
  readonly providerModels: ProviderModelsService;
  readonly codexAuth: ICodexAuthService;
  readonly platformCommands: IPlatformCommands;
  readonly codexHomeAuth?: Pick<
    CodexHomeAuthService,
    'snapshot' | 'transition'
  >;
  readonly statusCache: Pick<AuthStatusCache, 'duringCodexTransition'>;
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
    this.deps.rpcHandler.registerMethod<
      AuthCodexLoginParams,
      AuthCodexLoginResponse
    >('auth:codexLogin', async (raw) => {
      const parsed = CodexLoginParamsSchema.safeParse(raw);
      const auth = this.deps.codexHomeAuth;
      const home = resolveCodexHome();
      // degradation-audit: reported - Missing home evidence refuses login with confirmation-required.
      const before = await auth?.snapshot(home).catch(() => undefined);
      // Busy snapshots are also stale. Never enqueue a restart behind the
      // interactive attempt that is still waiting for its terminal callback.
      if (parsed.success && before?.busy)
        return { success: false, reason: 'busy', codexHome: before };
      if (
        !parsed.success ||
        !auth ||
        !before ||
        before.reason === 'stale' ||
        parsed.data.expectedRevision !== before.revision ||
        (before.homeAccount === 'apiKey' ||
          before.homeAccount === 'unknown') !==
          (parsed.data.confirmation === 'B')
      )
        return {
          success: false,
          reason: 'confirmation-required',
          codexHome: before,
        };

      // Return live device/browser instructions immediately, but hold both
      // admission and status fences until the terminal callback (also cancel).
      let publish!: (response: AuthCodexLoginResponse) => void;
      const live = new Promise<AuthCodexLoginResponse>((resolve) => {
        publish = resolve;
      });
      let terminal: CodexLoginState | undefined;
      let started = false;
      const perform = async () => {
        started = true;
        let closed = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const login = this.deps.codexLogin;
          if (!login) return await this.runCommand();
          let finish!: (state: CodexLoginState) => void;
          const done = new Promise<CodexLoginState>((resolve) => {
            finish = resolve;
          });
          // Only a newly created attempt emits to this observer. Reused
          // attempts return their state to start() without attaching it.
          let attemptId: string | undefined;
          const observe = (state: CodexLoginState) => {
            if (closed || terminal) return;
            attemptId ??= state.attemptId;
            if (state.attemptId !== attemptId) return;
            if (
              state.status === 'succeeded' ||
              state.status === 'cancelled' ||
              state.status === 'failed'
            ) {
              terminal = this.safeState(state);
              finish(terminal);
            } else this.broadcast(this.safeState(state));
          };
          const mode = parsed.data.mode ?? 'browser';
          const deadline = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => {
              if (attemptId && !terminal)
                observe({
                  attemptId,
                  mode,
                  status: 'failed',
                  errorCode: 'timeout',
                });
              resolve(undefined);
            }, LOGIN_DEADLINE_MS);
            timer.unref();
          });
          const start = login.start(
            {
              mode,
              restart: parsed.data.restart ?? false,
            },
            observe,
          );
          const state = await Promise.race([start, deadline]);
          if (!state) return false;
          if (!attemptId || state.attemptId !== attemptId) {
            terminal = undefined;
            return false;
          }
          if (!terminal) {
            if (
              state.status === 'starting' ||
              state.status === 'running' ||
              state.status === 'awaiting-user'
            )
              publish({ success: true, state: this.safeState(state) });
            else observe(state);
          }
          const result = await Promise.race([done, deadline]);
          return result?.status === 'succeeded';
        } catch {
          // degradation-audit: reported - the local log gets a fixed sign-in failure line and the transition receives false.
          this.deps.logger.error('RPC: auth:codexLogin sign-in failed');
          this.deps.sentryService.captureException(
            new Error('Codex sign-in failed'),
            {
              errorSource: 'AuthRpcHandlers.registerCodexLogin',
            },
          );
          return false;
        } finally {
          closed = true;
          clearTimeout(timer);
        }
      };
      // degradation-audit: reported - The settled login result reports failure without forwarding the home transition error.
      const settled = this.deps.statusCache
        .duringCodexTransition(() =>
          auth.transition(home, before.revision, 'chatgpt', perform),
        )
        .catch(() => false)
        .then(async (success): Promise<AuthCodexLoginResponse> => {
          // degradation-audit: optional-capability - The login outcome stands without a post-login home snapshot. No home details are inferred.
          const codexHome = await auth.snapshot(home).catch(() => undefined);
          if (!started)
            return {
              success: false,
              reason: codexHome?.busy ? 'busy' : 'confirmation-required',
              codexHome,
            };
          if (success) this.refresh();
          if (terminal) {
            this.broadcast(terminal);
            return {
              success,
              codexHome,
              state: terminal,
              ...(terminal.status === 'failed'
                ? { error: this.codexErrorCopy(terminal) }
                : {}),
            };
          }
          return success
            ? { success, codexHome }
            : {
                success,
                codexHome,
                error: 'Codex sign-in did not complete. Try again.',
              };
        });
      return Promise.race([live, settled]);
    });
  }

  private async runCommand(): Promise<boolean> {
    const runner = asAuthCommandRunner(this.deps.platformCommands);
    if (!runner) return false;
    const result = await runner.runAuthCommand({
      provider: CODEX_PROVIDER_ID,
      name: 'Codex Login',
      command: 'codex login --device-auth',
    });
    return result.success;
  }

  registerCodexLoginCancel(): void {
    this.deps.rpcHandler.registerMethod<
      AuthCodexLoginCancelParams,
      AuthCodexLoginCancelResponse
    >('auth:codexLoginCancel', async () => ({
      cancelled: this.deps.codexLogin?.cancel() ?? false,
    }));
  }

  private safeState(state: CodexLoginState): CodexLoginState {
    const { error: _error, ...safe } = state;
    return state.status === 'failed'
      ? { ...safe, error: this.codexErrorCopy(state) }
      : safe;
  }

  private refresh(): void {
    try {
      this.deps.codexAuth.clearCache();
      this.deps.providerModels.clearCache('openai-codex');
      this.deps.providerModels.clearCache('codex-api');
      void this.deps.sdkAdapter.reset().catch(() => {
        this.deps.logger.error('RPC: auth:codexLogin adapter reset failed');
      });
    } catch {
      this.deps.logger.error('RPC: auth:codexLogin cache refresh failed');
    }
  }

  private broadcast(state: CodexLoginState): void {
    void this.deps.webviewManager
      ?.broadcastMessage(MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, state)
      .catch(() =>
        this.deps.logger.warn('RPC: auth:codexLogin status broadcast failed'),
      );
  }

  private codexErrorCopy(state: CodexLoginState): string {
    switch (state.errorCode) {
      case 'unavailable':
        return 'The Codex CLI is unavailable. Try again.';
      case 'spawn-failed':
        return 'Codex sign-in could not be started. Try again.';
      case 'exited':
        return 'Codex sign-in did not complete. Try again.';
      case 'timeout':
        return 'Codex sign-in timed out. Try again.';
      case 'no-credentials':
        return 'Codex sign-in finished, but no login was found. Try again.';
      default:
        return 'Failed to start Codex login.';
    }
  }
}
