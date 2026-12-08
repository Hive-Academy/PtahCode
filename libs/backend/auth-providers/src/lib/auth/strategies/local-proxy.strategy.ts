/**
 * Local Proxy Strategy
 *
 * Handles authentication for local providers that require a translation proxy:
 * - LM Studio (OpenAI-compatible local server + translation proxy)
 *
 * These providers speak the OpenAI protocol and need a translation proxy
 * to convert between Anthropic Messages API and OpenAI Chat Completions API.
 *
 * Extracted from AuthManager.configureLocalProvider().
 */

import { injectable, inject } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import type {
  IAuthStrategy,
  AuthConfigureResult,
  AuthConfigureContext,
} from '../auth-strategy.types';
import { AUTH_PROVIDERS_TOKENS } from '../../di/tokens';
import type { ProviderModelsService } from '../../provider-models.service';
import type { LocalModelTranslationProxy } from '../../providers/local/local-model-translation-proxy';
import { LOCAL_PROXY_TOKEN_PLACEHOLDER } from '../../providers/local';
import type { AuthEnv } from '@ptah-extension/shared';

@injectable()
export class LocalProxyStrategy implements IAuthStrategy {
  readonly name = 'LocalProxyStrategy';

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_LM_STUDIO_PROXY)
    private readonly lmStudioProxy: LocalModelTranslationProxy,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
  ) {}

  async configure(context: AuthConfigureContext): Promise<AuthConfigureResult> {
    const { providerId, authEnv } = context;

    this.logger.info(`[${this.name}] Configuring local provider: LM Studio`);
    const proxy = this.lmStudioProxy;
    let proxyUrl: string;
    try {
      if (proxy.isRunning()) {
        proxyUrl = proxy.getUrl() ?? '';
        if (!proxyUrl) {
          this.logger.error(
            `[${this.name}] Proxy reports running but returned no URL`,
          );
          return {
            configured: false,
            details: [],
            errorMessage: 'Translation proxy URL unavailable. Try restarting.',
          };
        }
        this.logger.info(
          `[${this.name}] LM Studio translation proxy already running at ${proxyUrl}`,
        );
      } else {
        const result = await proxy.start();
        proxyUrl = result.url;
        this.logger.info(
          `[${this.name}] LM Studio translation proxy started at ${proxyUrl}`,
        );
      }
    } catch (error) {
      this.sentryService.captureException(
        error instanceof Error ? error : new Error(String(error)),
        {
          errorSource: 'LocalProxyStrategy.configure',
          activeProvider: providerId,
        },
      );
      this.logger.error(
        `[${this.name}] Failed to start LM Studio translation proxy: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {
        configured: false,
        details: [],
        errorMessage:
          'LM Studio is not running. Start LM Studio and try again.',
      };
    }
    // The pair used to be written globally as well (GitHub issue #1715),
    // which pointed every unrelated child of this host at this loopback
    // proxy — and kept pointing them there after it was disposed.
    const resolved: Readonly<AuthEnv> = {
      ANTHROPIC_BASE_URL: proxyUrl,
      ANTHROPIC_AUTH_TOKEN: LOCAL_PROXY_TOKEN_PLACEHOLDER,
    };
    Object.assign(authEnv, resolved);
    this.providerModels.switchActiveProvider(providerId);
    this.providerModels.registerDynamicFetcher(providerId, () =>
      proxy.listModels(),
    );

    this.logger.info(
      `[${this.name}] Using LM Studio via translation proxy (${proxyUrl})`,
    );
    this.logger.info(
      `[${this.name}] Set ANTHROPIC_BASE_URL=${proxyUrl}, ANTHROPIC_AUTH_TOKEN=<proxy-managed>`,
    );

    return {
      configured: true,
      details: [`LM Studio (local via translation proxy at ${proxyUrl})`],
      providerEnv: resolved,
    };
  }

  async teardown(): Promise<void> {
    await this.stopProxyIfRunning(this.lmStudioProxy, 'LM Studio');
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
        `[${this.name}] Stopping ${proxyName} proxy (switching to LM Studio provider)`,
      );
      try {
        await proxy.stop();
      } catch (error) {
        this.sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'LocalProxyStrategy.stopProxyIfRunning' },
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
