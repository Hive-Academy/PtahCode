/**
 * OpenCode Go data directory helper, plus a permanently-disabled sync
 * owner-attribution hook.
 *
 * OpenCode Go plan-usage quota is now read through the documented
 * `GET https://opencode.ai/inference/go/v1/usage` endpoint, authenticated
 * with an explicit Go API key stored through Ptah's own secret storage
 * (`IAuthSecretsService.getProviderKey('opencode-go')` via
 * `PlanCredentialSource`, the same `provider-key` slot the OpenCode Go model
 * proxy already uses — see `api-key.strategy.ts` and
 * `register-providers.ts`). See `readers/opencode-go-plan-usage.reader.ts`
 * for the reader itself.
 *
 * This module no longer sniffs OpenCode's own `auth.json` or `opencode.db`
 * for a key: that read an undocumented private endpoint and credential
 * material Ptah never stored itself, so it was removed.
 *
 * `hasOpenCodeGoCredentialSync` is kept, exported, and always returns
 * `false` only so `provider-owner.resolver.ts::ownerForOpenCode` (out of
 * scope for this change) keeps compiling against its existing call site. A
 * running OpenCode CLI lane now always falls through to the generic
 * `opencode` CLI-store owner bucket instead of a Go-specific one, until a
 * follow-up gives that resolver a stored-key-based signal instead of
 * sniffing `auth.json`/`opencode.db`.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * OpenCode's data directory: `$XDG_DATA_HOME/opencode`, else
 * `<HOME | USERPROFILE | homedir()>/.local/share/opencode`.
 */
export function openCodeDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const dataHome =
    env['XDG_DATA_HOME']?.trim() ||
    join(env['HOME'] || env['USERPROFILE'] || homedir(), '.local', 'share');
  return join(dataHome, 'opencode');
}

/**
 * Always `false`: Go-specific CLI-lane owner attribution no longer sniffs
 * OpenCode's `auth.json` or `opencode.db` for a key. Kept only so
 * `provider-owner.resolver.ts::ownerForOpenCode` keeps compiling against its
 * existing no-arg call site; see the follow-up noted in the module doc
 * comment above.
 */
export function hasOpenCodeGoCredentialSync(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for call-site compatibility
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return false;
}

/**
 * Test seam kept for `provider-owner.resolver.spec.ts`. There is no cache
 * left to reset: the auth.json/opencode.db sniffing it backed was removed.
 */
export function resetOpenCodeGoCredentialCacheForTests(): void {
  // Intentionally empty: no module-level cache remains to clear.
}
