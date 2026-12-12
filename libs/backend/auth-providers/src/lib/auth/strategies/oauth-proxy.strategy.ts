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
  isNativeRuntimeAuthIntent,
  nativeRuntimeOwnedDetail,
} from '../codex-native-runtime-refusal';
import { AUTH_PROVIDERS_TOKENS } from '../../di/tokens';
import type { ICodexAuthService } from '../../providers/codex/codex-provider.types';
import { isCodexConnectionId, isProviderSessionProviderId } from '@ptah-extension/shared';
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
    if (isCodexConnectionId(providerId)) {
      return this.configureCodex(context);
    }
    return {
      configured: false,
      details: [],
      errorMessage: unavailableProviderMessage(providerId),
    };
  }

  async teardown(): Promise<void> {
    this.codexAuth.clearCache();
  }

  /**
   * Both Codex connections share this refusal route.
   * Native authentication is owned by the runtime. Legacy requests fail explicitly.
   */
  private async configureCodex(
    context: AuthConfigureContext,
  ): Promise<AuthConfigureResult> {
    const { operationContext } = context;
    if (isNativeRuntimeAuthIntent(context.providerId, operationContext)) {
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
