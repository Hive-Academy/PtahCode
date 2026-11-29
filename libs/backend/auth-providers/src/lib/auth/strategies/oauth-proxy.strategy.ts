/**
 * OAuth Proxy Strategy
 *
 * Handles authentication for OAuth-based providers that require a translation proxy:
 * - OpenAI Codex (native runtime only; legacy OAuth proxy requests fail)
 * - Kimi Code (Kimi Code CLI login from ~/.kimi-code, stored API key as a
 *   fallback, Kimi Code Messages relay proxy)
 */

import { injectable, inject } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import type {
  IAuthStrategy,
  AuthConfigureResult,
  AuthConfigureContext,
} from '../auth-strategy.types';
import {
  CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
  isNativeCodexAuthIntent,
  nativeRuntimeOwnedDetail,
} from '../codex-native-runtime-refusal';
import { AUTH_PROVIDERS_TOKENS } from '../../di/tokens';
import type { ProviderModelsService } from '../../provider-models.service';
import type { ICodexAuthService } from '../../providers/codex/codex-provider.types';
import type { IKimiCodeAuthService } from '../../providers/kimi-code/kimi-code-provider.types';
import {
  KIMI_CODE_PROVIDER_ID,
  kimiCodeUnavailableMessage,
} from '../../providers/kimi-code/kimi-code-provider.types';
import { unavailableProviderMessage } from '../provider-auth.error';
import type { ITranslationProxy } from '../../translation';
import {
  KIMI_CODE_PROXY_TOKEN_PLACEHOLDER,
  isProviderSessionProviderId,
  type AuthEnv,
} from '@ptah-extension/shared';

@injectable()
export class OAuthProxyStrategy implements IAuthStrategy {
  readonly name = 'OAuthProxyStrategy';

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH)
    private readonly codexAuth: ICodexAuthService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_KIMI_CODE_AUTH)
    private readonly kimiCodeAuth: IKimiCodeAuthService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_KIMI_CODE_PROXY)
    private readonly kimiCodeProxy: ITranslationProxy,
  ) {}

  async configure(context: AuthConfigureContext): Promise<AuthConfigureResult> {
    const { providerId, authEnv } = context;
    // Provider sessions manage sign-in through their native runtimes.
    if (isProviderSessionProviderId(providerId)) {
      return {
        configured: false,
        details: [nativeRuntimeOwnedDetail(providerId)],
      };
    }
    if (providerId === KIMI_CODE_PROVIDER_ID) {
      this.codexAuth.stopWatchingAuthFile();
      return this.configureKimiCode(providerId, authEnv);
    }
    await this.stopKimiCode();
    if (providerId === 'openai-codex') {
      return this.configureCodexOAuth(context);
    }
    this.codexAuth.stopWatchingAuthFile();
    return {
      configured: false,
      details: [],
      errorMessage: unavailableProviderMessage(providerId),
    };
  }

  async teardown(): Promise<void> {
    this.codexAuth.stopWatchingAuthFile();
    this.codexAuth.clearCache();
    await this.stopKimiCode();
    this.kimiCodeAuth.clearCache();
  }

  private async stopKimiCode(): Promise<void> {
    await this.stopProxyIfRunning(this.kimiCodeProxy, 'Kimi Code');
    this.kimiCodeAuth.stopWatching();
  }

  /**
   * Configure Kimi Code: the Kimi Code CLI login first, the stored Kimi Code
   * API key as a fallback, both served through the Kimi Code proxy so a
   * 15-minute OAuth token stays fresh for sessions of any length.
   */
  private async configureKimiCode(
    providerId: string,
    authEnv: AuthEnv,
  ): Promise<AuthConfigureResult> {
    this.logger.info(`[${this.name}] Configuring OAuth provider: Kimi Code`);
    // Watch first, so a later `kimi login` re-initializes the adapter even
    // when no credential exists yet.
    this.kimiCodeAuth.startWatching();
    // A failed refresh is not fatal: the stored key may still serve.
    await this.kimiCodeAuth.ensureFresh();
    const status = await this.kimiCodeAuth.getStatus();
    if (status.credentialSource === 'none') {
      this.logger.warn(
        `[${this.name}] Kimi Code has no CLI login and no stored API key`,
      );
      return {
        configured: false,
        details: [],
        errorMessage: kimiCodeUnavailableMessage(
          status.stale ? 'stale' : 'signed-out',
        ),
      };
    }

    let proxyUrl: string;
    try {
      const running = this.kimiCodeProxy.isRunning()
        ? this.kimiCodeProxy.getUrl()
        : undefined;
      proxyUrl = running ?? (await this.kimiCodeProxy.start()).url;
    } catch (error) {
      this.sentryService.captureException(
        error instanceof Error ? error : new Error(String(error)),
        {
          errorSource: 'OAuthProxyStrategy.configureKimiCode',
          activeProvider: providerId,
        },
      );
      this.logger.error(
        `[${this.name}] Failed to start Kimi Code proxy`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        configured: false,
        details: [],
        errorMessage:
          'Failed to start Kimi Code proxy. Check if a local port is available.',
      };
    }
    authEnv.ANTHROPIC_BASE_URL = proxyUrl;
    authEnv.ANTHROPIC_AUTH_TOKEN = KIMI_CODE_PROXY_TOKEN_PLACEHOLDER;
    authEnv.ANTHROPIC_API_KEY = '';
    process.env['ANTHROPIC_BASE_URL'] = proxyUrl;
    process.env['ANTHROPIC_AUTH_TOKEN'] = KIMI_CODE_PROXY_TOKEN_PLACEHOLDER;
    delete process.env['ANTHROPIC_API_KEY'];
    this.providerModels.switchActiveProvider(providerId);

    const source =
      status.credentialSource === 'cli-login'
        ? 'Kimi Code CLI sign-in'
        : 'Kimi Code API key';
    this.logger.info(
      `[${this.name}] Using Kimi Code via proxy (${proxyUrl}); credential source: ${status.credentialSource}`,
    );
    return {
      configured: true,
      details: [`Kimi Code (${source} via local proxy at ${proxyUrl})`],
    };
  }

  /**
   * Configure OpenAI Codex OAuth authentication.
   * Native authentication is owned by the runtime. Legacy requests fail explicitly.
   */
  private async configureCodexOAuth(
    context: AuthConfigureContext,
  ): Promise<AuthConfigureResult> {
    const { operationContext } = context;
    if (isNativeCodexAuthIntent(operationContext)) {
      return {
        configured: false,
        details: ['Codex authentication is owned by the native runtime.'],
      };
    }

    return {
      configured: false,
      details: [],
      errorMessage: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
    };
  }

  /**
   * Stop a translation proxy if it's running.
   */
  private async stopProxyIfRunning(
    proxy: { isRunning(): boolean; stop(): Promise<void> },
    proxyName: string,
  ): Promise<void> {
    if (proxy.isRunning()) {
      this.logger.info(
        `[${this.name}] Stopping ${proxyName} proxy (switching to different provider)`,
      );
      try {
        await proxy.stop();
      } catch (error) {
        this.sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'OAuthProxyStrategy.stopProxyIfRunning' },
        );
        this.logger.warn(
          `[${this.name}] Failed to stop ${proxyName} proxy: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }
}
