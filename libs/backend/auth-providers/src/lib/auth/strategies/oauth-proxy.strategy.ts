/**
 * OAuth Proxy Strategy
 *
 * Dispatches the existing OAuth strategy route to native Codex auth ownership.
 */

import { injectable, inject } from 'tsyringe';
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
import type { ICodexAuthService } from '../../providers/codex/codex-provider.types';
import { isProviderSessionProviderId } from '@ptah-extension/shared';
import { unavailableProviderMessage } from '../provider-auth.error';

@injectable()
export class OAuthProxyStrategy implements IAuthStrategy {
  readonly name = 'OAuthProxyStrategy';

  constructor(
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH)
    private readonly codexAuth: ICodexAuthService,
  ) {}

  async configure(context: AuthConfigureContext): Promise<AuthConfigureResult> {
    const { providerId } = context;
    // Provider sessions manage sign-in through their native runtimes.
    if (isProviderSessionProviderId(providerId)) {
      return {
        configured: false,
        details: [nativeRuntimeOwnedDetail(providerId)],
      };
    }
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

}
