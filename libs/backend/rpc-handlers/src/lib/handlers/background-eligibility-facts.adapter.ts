import type {
  BackgroundEligibilityFactsPort,
  BackgroundProviderFactsInput,
} from '@ptah-extension/agent-sdk';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  getAnthropicProvider,
  getProviderSessionProfile,
  isDirectAnthropic,
  type AuthEnv,
  type ProviderSessionProfileId,
} from '@ptah-extension/shared';
import type { IAuthSecretsService } from '@ptah-extension/vscode-core';
import type { ProviderSessionEligibilityStatus } from '../chat/provider-session-host/provider-session-auth-status';
import type { ConnectionCheckRecorder } from '../utils/connection-check-recorder';
import { CODEX_PROVIDER_ID } from './auth/auth-provider-ids';

interface BackgroundEligibilityFactsSources {
  readonly secrets: () => Pick<IAuthSecretsService, 'getCredential' | 'hasProviderKey'>;
  readonly authEnv: () => AuthEnv;
  readonly checks: Pick<ConnectionCheckRecorder, 'get'>;
  readonly readSession: (profile: ProviderSessionProfileId) => ProviderSessionEligibilityStatus | undefined;
}

const DISCONNECTED: BackgroundProviderFactsInput = {
  connection: 'disconnected', authenticated: false, stale: false,
};
const AUTHENTICATED: BackgroundProviderFactsInput = {
  connection: 'connected', authenticated: true, stale: false,
};
const CHECKED_ON_OPEN: BackgroundProviderFactsInput = {
  connection: 'connected', authenticated: false, authenticationCheckedOnOpen: true, stale: false,
};
const SIGNED_OUT: BackgroundProviderFactsInput = {
  connection: 'connected', authenticated: false, stale: false,
};

export class BackgroundEligibilityFactsAdapter implements BackgroundEligibilityFactsPort {
  constructor(private readonly sources: BackgroundEligibilityFactsSources) {}

  async readProviderFacts(
    providerIds: readonly string[],
    _workspaceRoot?: string,
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, BackgroundProviderFactsInput>> {
    if (signal?.aborted) return new Map();
    const entries = await Promise.all([...new Set(providerIds)].map(async providerId => {
      try {
        return [providerId, await this.readProvider(providerId)] as const;
      } catch {
        // An unreadable source affects only its provider. Source errors can carry secrets.
        return [providerId, DISCONNECTED] as const;
      }
    }));
    return new Map(signal?.aborted ? [] : entries);
  }

  private async readProvider(providerId: string): Promise<BackgroundProviderFactsInput> {
    const isClaude = providerId === 'claude-cli' || providerId === ANTHROPIC_DIRECT_PROVIDER_ID;
    const check = this.sources.checks.get(isClaude ? 'claude-cli' : providerId);
    if (isClaude) {
      if (check?.status === 'verified') return AUTHENTICATED;
      const env = this.sources.authEnv();
      if (isDirectAnthropic(env) && (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)) {
        return AUTHENTICATED;
      }
      if (await this.sources.secrets().getCredential('apiKey')) return AUTHENTICATED;
      // The user can sign into Claude outside Ptah. An earlier failed check
      // cannot stand in for the SDK's ambient login on the next launch.
      return CHECKED_ON_OPEN;
    }

    const profile = getProviderSessionProfile(providerId);
    const session = profile && this.sources.readSession(profile);
    if (session) {
      if (!session.installed) return DISCONNECTED;
      return {
        connection: 'connected',
        authenticated: session.authenticated,
        authenticationCheckedOnOpen: session.authenticationCheckedOnOpen,
        freshnessConfirmed: session.freshnessConfirmed,
        stale: false,
      };
    }

    if (providerId === CODEX_PROVIDER_ID || profile) {
      if (check?.reason === 'signed-out') return SIGNED_OUT;
      if (check?.reason === 'not-installed') return DISCONNECTED;
      if (check?.status === 'verified' && profile !== 'kimi') return AUTHENTICATED;
      // The runner checks installation separately and owns sign-in on open
      // when the host has no passive verdict.
      return CHECKED_ON_OPEN;
    }

    const provider = getAnthropicProvider(providerId);
    if (!provider) return DISCONNECTED;
    if (provider.authType === 'apiKey' || provider.apiKeyFallback) {
      if (await this.sources.secrets().hasProviderKey(providerId)) return AUTHENTICATED;
      if (provider.authType === 'apiKey') return DISCONNECTED;
    }
    return check?.status === 'verified' ? AUTHENTICATED : CHECKED_ON_OPEN;
  }
}
