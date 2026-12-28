import type { AuthEnv } from '@ptah-extension/shared';
import { isFirstPartyAnthropicBaseUrl } from './auto-compact-control';

export type BetaDecision =
  'sent' | 'third-party-endpoint' | 'no-api-credential';

/**
 * The env shapes the route summary accepts: the auth view the launch gates
 * read, or the composed child env (`Record<string, string>`) actually
 * assigned to `options.env`. #1766: the log must describe the child env, not
 * the narrower auth view a profile override can replace.
 */
export type ClaudeRouteEnv =
  AuthEnv | Readonly<Record<string, string | undefined>>;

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

/**
 * One env entry under the platform's name rules.
 *
 * Windows treats variable names case-insensitively, and the composed child
 * env keeps the spelling the user's shell used (`anthropic_base_url`), so an
 * exact lookup would miss the route the child actually runs. Elsewhere a
 * lowercase name is a different variable the child does not read, so the
 * lookup stays exact. Mirrors `authViewOf` / `composeChildEnv`.
 */
function envValue(
  env: ClaudeRouteEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  const entries = Object.entries(env);
  if (platform !== 'win32') {
    return entries.find(([key]) => key === name)?.[1];
  }
  const wanted = name.toUpperCase();
  // Duplicate casings cannot both exist in a real Windows env, but a plain
  // object can hold them; the last entry wins, as in `authViewOf`.
  let found: string | undefined;
  for (const [key, value] of entries) {
    if (key.toUpperCase() === wanted) found = value;
  }
  return found;
}

export type EndpointCategory = 'first-party' | 'third-party';

export function endpointCategory(
  baseUrl: string | undefined,
): EndpointCategory {
  return isFirstPartyAnthropicBaseUrl(baseUrl) ? 'first-party' : 'third-party';
}

export function describeClaudeRoute(
  input: ClaudeRouteInput,
  platform: NodeJS.Platform = process.platform,
) {
  const read = (name: string) => envValue(input.env, name, platform);
  return {
    account: input.named ? 'named' : 'ambient',
    ...(input.named ? { profileId: input.named.profileId } : {}),
    claudeConfigDir: input.claudeConfigDir,
    settingSources: input.settingSources,
    betas: input.betas ?? [],
    betaDecision: input.betaDecision,
    credential: credentialKind({
      ANTHROPIC_API_KEY: read('ANTHROPIC_API_KEY'),
      ANTHROPIC_AUTH_TOKEN: read('ANTHROPIC_AUTH_TOKEN'),
    }),
    endpoint: endpointCategory(read('ANTHROPIC_BASE_URL')),
  } as const;
}
