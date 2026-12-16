import type { AuthEnv } from '@ptah-extension/shared';
import { isFirstPartyAnthropicBaseUrl } from './auto-compact-control';

export type BetaDecision = 'sent' | 'third-party-endpoint' | 'no-api-credential';

/**
 * The env shapes the route summary accepts: the auth view the launch gates
 * read, or the composed child env (`Record<string, string>`) actually
 * assigned to `options.env`. #1766: the log must describe the child env, not
 * the narrower auth view a profile override can replace.
 */
export type ClaudeRouteEnv =
  | AuthEnv
  | Readonly<Record<string, string | undefined>>;

interface ClaudeRouteInput {
  named: { profileId: string } | undefined;
  claudeConfigDir: string;
  settingSources: readonly string[];
  betas: readonly string[] | undefined;
  betaDecision: BetaDecision;
  env: ClaudeRouteEnv;
}

export function credentialKind(
  env: ClaudeRouteEnv,
): 'api-key' | 'auth-token' | 'none' {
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
