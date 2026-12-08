/**
 * The one place a child environment is composed (#1715, batch B4).
 *
 * Every ambient spawn path routes through {@link composeChildEnv}, and every
 * named-route path through {@link composeNamedRouteChildEnv}. Having exactly
 * two functions is the point: the ordering below is the design, and a call
 * site that assembles its own env is a call site that can get the ordering
 * wrong.
 */

import type { ResolvedProviderEnv } from '@ptah-extension/shared';
import type { AmbientEnvSeed } from './ambient-env-seed';
import { providerEnvStripSet, stripProviderEnv } from './host-env-allowlist';

/** A child environment: positive only, ready to hand to a spawner. */
export type ChildEnv = Record<string, string>;

/**
 * Apply `values` over `base`, removing any **case variant** of each applied
 * name first.
 *
 * On Windows `{ Path, PATH }` or `{ anthropic_base_url, ANTHROPIC_BASE_URL }`
 * can both exist in a plain object even though the OS treats them as one
 * variable. A naive spread leaves the old variant sitting beside the new one
 * and the child's own resolution order decides which wins —
 * non-deterministically. Follows the precedent at `acp-spawn-env.ts:31-34`.
 */
function applyOver(
  base: ChildEnv,
  values: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
): ChildEnv {
  const entries = Object.entries(values);
  if (entries.length === 0) return base;
  const fold = (name: string) =>
    platform === 'win32' ? name.toUpperCase() : name;
  const incoming = new Set(entries.map(([key]) => fold(key)));
  for (const key of Object.keys(base)) {
    if (incoming.has(fold(key))) delete base[key];
  }
  for (const [key, value] of entries) base[key] = value;
  return base;
}

/**
 * Compose the child environment of an **ambient** path: the chat child, the
 * one-shot child, and the lane bases.
 *
 * Three ordered steps, which together are the whole of the Gate 2 decision
 * (D-016). None may be dropped:
 *
 * ```
 * base    = delete(hostEnv, providerEnvStripSet())   // 1
 * ambient = pick(ambientSeed, providerEnvStripSet()) // 2
 * child   = { ...base, ...ambient, ...resolved.vars } // 3
 * ```
 *
 * | Step | Guarantees | If omitted |
 * | --- | --- | --- |
 * | 1 | Nothing Ptah wrote, and nothing stale from an earlier configuration, survives into any child. | A stale `ANTHROPIC_BASE_URL` keeps routing traffic — the original bug. |
 * | 2 | The user's own exports survive (O-5, O-7 honoured). | The user's corporate gateway and their opencode/pi keys silently stop working. |
 * | 3 | A resolved value for the scope's own provider beats the user's ambient one. | Selecting a provider in the UI would not take effect for a user who also exports one. |
 *
 * **Precedence: `resolved.vars` > ambient seed > nothing.** The user's
 * non-provider environment is untouched by all three steps.
 *
 * `ambientSeed` is **required, not optional**. An optional parameter would
 * let a call site silently skip step 2 and re-break the two removals the
 * user refused. If a path genuinely must carry nothing ambient, it is a
 * named route — call {@link composeNamedRouteChildEnv} instead, which says
 * so at the call site.
 */
export function composeChildEnv(
  hostEnv: Readonly<Record<string, string | undefined>>,
  ambientSeed: AmbientEnvSeed,
  resolved: ResolvedProviderEnv,
  platform: NodeJS.Platform = process.platform,
): ChildEnv {
  // 1. Every provider name goes, including the user's own.
  const child = stripProviderEnv(hostEnv, platform);
  // 2. The user's own values come back — from the CAPTURED seed, never live
  //    `process.env`. The seed is the only thing that can tell a user's
  //    value from one Ptah wrote; reading live env here would re-admit
  //    exactly what step 1 removed. This is the single most defect-prone
  //    line in the design.
  const strip = providerEnvStripSet(platform);
  const fold = (name: string) =>
    platform === 'win32' ? name.toUpperCase() : name;
  const ambient: ChildEnv = {};
  for (const [key, value] of Object.entries(ambientSeed.values())) {
    if (strip.has(fold(key))) ambient[key] = value;
  }
  applyOver(child, ambient, platform);
  // 3. Ptah's value for THIS scope wins.
  applyOver(child, resolved.vars, platform);
  return child;
}

/**
 * Compose the child environment of a **named route**: the certified Claude
 * launch, the Codex app-server, the `buildSafeEnv` lanes and the usage
 * probes.
 *
 * `allowlistBase` is already closed by construction — it is
 * `hostEnvAllowlist()`'s output — so there is nothing to strip, and the
 * ambient seed is deliberately **not** applied: a named route must carry
 * nothing of the user's provider environment. That is the opposite of what
 * an ambient path needs, and conflating the two is the mistake this module
 * is split to prevent.
 */
export function composeNamedRouteChildEnv(
  allowlistBase: Readonly<Record<string, string>>,
  resolved: ResolvedProviderEnv,
  platform: NodeJS.Platform = process.platform,
): ChildEnv {
  return applyOver({ ...allowlistBase }, resolved.vars, platform);
}
