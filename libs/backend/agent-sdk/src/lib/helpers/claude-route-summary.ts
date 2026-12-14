import type { AuthEnv } from '@ptah-extension/shared';
import { isFirstPartyAnthropicBaseUrl } from './auto-compact-control';

export type BetaDecision = 'sent' | 'third-party-endpoint' | 'no-api-credential';

interface ClaudeRouteInput {
  named: { profileId: string } | undefined;
  claudeConfigDir: string;
  settingSources: readonly string[];
  betas: readonly string[] | undefined;
  betaDecision: BetaDecision;
  env: AuthEnv;
}

export function credentialKind(env: AuthEnv): 'api-key' | 'auth-token' | 'none' {
  if (env.ANTHROPIC_API_KEY?.trim()) return 'api-key';
  if (env.ANTHROPIC_AUTH_TOKEN?.trim()) return 'auth-token';
  return 'none';
}

export function describeClaudeRoute(input: ClaudeRouteInput) {
  return {
    account: input.named ? 'named' : 'ambient',
    ...(input.named ? { profileId: input.named.profileId } : {}),
    claudeConfigDir: input.claudeConfigDir,
    settingSources: input.settingSources,
    betas: input.betas ?? [],
    betaDecision: input.betaDecision,
    credential: credentialKind(input.env),
    endpoint: isFirstPartyAnthropicBaseUrl(input.env.ANTHROPIC_BASE_URL)
      ? 'first-party'
      : 'third-party',
  } as const;
}
