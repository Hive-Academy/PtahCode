/**
 * The two base-environment builders of the provider-env redesign (#1715,
 * batch B2).
 *
 * Ptah has **two** env models and they must never drift into contradiction,
 * which is why both live in this one module:
 *
 * | Model | Base is | Used by |
 * | --- | --- | --- |
 * | **ALLOWLIST** | {@link hostEnvAllowlist} | paths that already had an allowlist: the certified named-route launch, the Codex app-server, the `buildSafeEnv` lanes, the usage probes |
 * | **STRIP** | host env minus {@link providerEnvStripSet} | paths that exist to *inherit* the user's environment: the chat child, the one-shot child, the lane bases |
 *
 * The allowlist is for **named routes**, which must carry nothing of the
 * user's. The strip set is for **ambient routes**, which must carry
 * everything of the user's *except* provider auth and routing. Using the
 * allowlist on an ambient path would silently drop `GH_TOKEN`,
 * `SSH_AUTH_SOCK`, `CLAUDE_CONFIG_DIR` and the Bedrock/Vertex variables that
 * those children legitimately need.
 *
 * The invariant that keeps them honest:
 * `providerEnvStripSet() ∩ hostEnvAllowlist()` is **empty**, asserted in
 * `host-env-allowlist.spec.ts`.
 */

import {
  AUTH_ENV_KEYS,
  PROVIDER_CONFIG_LOCATION_ENV_VARS,
  providerCredentialEnvVars,
} from '@ptah-extension/shared';
import { CLAUDE_CERTIFIED_ENV_KEYS } from './claude-certified-launch';

/**
 * Platform names `buildSafeEnv` has always passed through, extracted so the
 * shared allowlist can be derived from this list rather than from a
 * hand-copied transcription of it.
 *
 * Order and casing are the host's, not normalised: `SystemRoot`, `windir` and
 * `CommonProgramFiles` are spelled the way Windows spells them, because
 * children read them as spelled.
 */
export const BUILD_SAFE_ENV_PLATFORM_NAMES = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'COMSPEC',
  'HOMEDRIVE',
  'HOMEPATH',
  'windir',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMDATA',
  'CommonProgramFiles',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_ENV',
  'npm_config_prefix',
  'npm_config_cache',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'LANG',
  'LC_ALL',
  'TERM',
  'SHELL',
] as const;

/**
 * Fold a variable name for comparison. Windows treats names
 * case-insensitively, so `Path` and `PATH` are one variable there.
 *
 * Mirrors `acp-spawn-env.ts:25-26`, the existing precedent.
 */
function foldName(name: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? name.toUpperCase() : name;
}

/**
 * Every name the shared allowlist admits, as the **mechanical union** of the
 * two lists that exist today.
 *
 * Derived, never transcribed (the plan's B2 criterion 3): an addition to
 * either source list flows through here, so the shared list cannot fall
 * behind the way the four copies of the auth key space did.
 *
 * Folded, because the two sources spell the same names differently
 * (`SystemRoot` vs `SYSTEMROOT`, `windir` vs `WINDIR`).
 */
export function hostEnvAllowlistNames(
  platform: NodeJS.Platform = process.platform,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const name of BUILD_SAFE_ENV_PLATFORM_NAMES) {
    names.add(foldName(name, platform));
  }
  for (const name of CLAUDE_CERTIFIED_ENV_KEYS) {
    names.add(foldName(name, platform));
  }
  return names;
}

/**
 * The platform base for every allowlist consumer: the host's own entries for
 * the allowed names, with the **host's casing** preserved.
 *
 * Positive by construction — a name the host does not set is simply absent,
 * never present with `undefined`. Matching is case-insensitive on Windows but
 * the emitted key is whatever the host called it, because a child that reads
 * `Path` must find `Path`.
 *
 * **Invariant (three categories, not two):** no provider-auth name, no
 * provider-identity name and no provider **config-location** name may ever
 * appear here. A consumer needing a config-location variable adds it back
 * explicitly, as `codex-app-server-process.ts:273` already does.
 */
export function hostEnvAllowlist(
  hostEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const allowed = hostEnvAllowlistNames(platform);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(hostEnv)) {
    if (value === undefined) continue;
    if (allowed.has(foldName(key, platform))) out[key] = value;
  }
  return out;
}

/**
 * Every provider auth, routing and identity variable name: the denylist the
 * ambient paths subtract from the host environment.
 *
 * **Derived from four sources in code, never hand-listed:**
 * 1. `providerCredentialEnvVars()` — the provider registry's `authEnvVar`
 *    values, the Anthropic routing variable and the third-party key names;
 * 2. `AUTH_ENV_KEYS` — the 15 `AuthEnv` keys, which is where the per-tier
 *    model/name/description/capability variables come from.
 *
 * `PROVIDER_IDENTITY_ENV_KEYS` (`sdk-query-runner.service.ts:140-144`) and
 * `CHAT_AUTH_KEYS` (`provider-auth-resolver.ts:68-73`) need no separate term:
 * both are `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` /
 * `ANTHROPIC_BASE_URL` plus `ALL_TIER_ENV_KEYS`, and every one of those is
 * already an `AUTH_ENV_KEYS` member. `host-env-allowlist.spec.ts` asserts
 * that subset relation rather than leaving it as a comment, so the day one of
 * those lists grows a name of its own, the test fails.
 *
 * **Never a member:** any platform name, and any provider config-location
 * name (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME`) —
 * stripping the first would silently relocate an ambient-OAuth user's config
 * directory to `~/.claude`.
 *
 * Returned folded, so membership tests are case-correct on Windows.
 */
export function providerEnvStripSet(
  platform: NodeJS.Platform = process.platform,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const name of providerCredentialEnvVars()) {
    names.add(foldName(name, platform));
  }
  for (const name of AUTH_ENV_KEYS) {
    names.add(foldName(name, platform));
  }
  // Defence in depth: a config-location name must never reach the strip set,
  // whatever a future source list says. Cheap, and it fails loudly in tests.
  for (const name of PROVIDER_CONFIG_LOCATION_ENV_VARS) {
    names.delete(foldName(name, platform));
  }
  return names;
}

/**
 * Step 1 of the three-step composition: the host environment with **every**
 * provider name removed.
 *
 * Returns a **positive** record — keys are deleted, not set to `undefined`.
 * That is the point of retiring the present-`undefined` contract the old
 * resolver used (`provider-auth-resolver.ts:491-514`): an `undefined` value
 * survives `JSON` round-trips and structured clone as a *present* key, which
 * is how a blanked variable came back to life across a worker boundary.
 *
 * This removes the user's own provider values too. That is deliberate and
 * only half of the model — step 2 restores them from the captured ambient
 * seed, which is the only thing that can tell a user's value from one Ptah
 * wrote. See {@link AmbientEnvSeed}.
 */
export function stripProviderEnv(
  base: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const strip = providerEnvStripSet(platform);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (strip.has(foldName(key, platform))) continue;
    out[key] = value;
  }
  return out;
}
