/**
 * `provider:localHealth` (TASK_2027_049_93ca): is a built-in local model
 * server (Unsloth Studio today) reachable, is its saved key accepted, and is
 * a model loaded.
 *
 * - Params pass `ProviderLocalHealthParamsSchema` first; a failed parse
 *   throws `INVALID_PARAMS`. Only the ids in `LOCAL_HEALTH_PROVIDER_IDS` pass.
 * - The address is the saved `provider.<id>.baseUrl`, else the entry's
 *   default. The probe sends the key only to 127.0.0.1 or [::1].
 * - An unhealthy server is a `state` in the result, never a rejection.
 * - The probe runs a server request with the desktop's saved key, so only the
 *   desktop window may call it. The remote gate refuses it too (`HOST_ONLY`);
 *   the check here holds also when that gate has an error.
 * - Logs carry the provider id and the state only, never the key or address.
 */

import { inject, injectable } from 'tsyringe';
import {
  RpcUserError,
  TOKENS,
  type ConfigManager,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { createLocalProviderHealthProbe } from '@ptah-extension/auth-providers';
import {
  getAnthropicProvider,
  type LocalHealthProviderId,
  type ProviderLocalHealthParams,
  type ProviderLocalHealthResult,
  type RpcMethodName,
} from '@ptah-extension/shared';
import { ProviderLocalHealthParamsSchema } from '@ptah-extension/shared/schemas';
import { currentRpcSource } from '../remote-access';

const METHOD = 'provider:localHealth';

@injectable()
export class LocalProviderHealthRpcHandlers {
  static readonly METHODS = [
    METHOD,
  ] as const satisfies readonly RpcMethodName[];

  private readonly probe: ReturnType<typeof createLocalProviderHealthProbe>;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(TOKENS.CONFIG_MANAGER)
    private readonly configManager: ConfigManager,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    authSecrets: IAuthSecretsService,
  ) {
    this.probe = createLocalProviderHealthProbe(
      async (id) => (await authSecrets.getProviderKey(id)) ?? undefined,
    );
  }

  register(): void {
    this.rpcHandler.registerMethod<
      ProviderLocalHealthParams,
      ProviderLocalHealthResult
    >(METHOD, async (raw: unknown) => {
      if (currentRpcSource().kind !== 'desktop') {
        throw new RpcUserError(
          `${METHOD} is available in the desktop app only.`,
          'REMOTE_FORBIDDEN',
        );
      }
      const parsed = ProviderLocalHealthParamsSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        throw new RpcUserError(
          `${METHOD}: the request is not valid.`,
          'INVALID_PARAMS',
        );
      }
      return this.check(parsed.data.providerId);
    });
  }

  private async check(
    providerId: LocalHealthProviderId,
  ): Promise<ProviderLocalHealthResult> {
    const entry = getAnthropicProvider(providerId);
    if (!entry) {
      // LOCAL_HEALTH_PROVIDER_IDS names built-in entries only; a missing one is a build defect.
      throw new RpcUserError(
        `${METHOD}: this provider is not available.`,
        'INVALID_PARAMS',
      );
    }
    const saved = this.configManager.get<unknown>(
      `provider.${providerId}.baseUrl`,
    );
    const baseUrl =
      typeof saved === 'string' && saved.trim() ? saved : entry.baseUrl;
    const result = await this.probe({
      providerId,
      baseUrl,
      requiresKey:
        (entry.authType ?? 'apiKey') === 'apiKey' &&
        !entry.isLocal &&
        !entry.supportsOptionalApiKey,
    });
    if (result.state !== 'ready') {
      this.logger.debug('[LOCAL_HEALTH] provider not ready', {
        providerId,
        state: result.state,
        notLocal: result.notLocal === true,
      });
    }
    return result;
  }
}
