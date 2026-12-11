/**
 * The one place a child environment is composed (#1715, batch B4).
 *
 * Every ambient spawn path routes through {@link composeChildEnv}, and every
 * named-route path through {@link composeNamedRouteChildEnv}. Having exactly
 * two functions is the point: the ordering below is the design, and a call
 * site that assembles its own env is a call site that can get the ordering
 * wrong.
 */

import {
  ANTHROPIC_ROUTING_ENV_VAR,
  PROVIDER_CREDENTIAL_ENV_VARS,
  baseUrlHost,
  type ResolvedProviderEnv,
} from '@ptah-extension/shared';
import type { AmbientEnvSeed } from './ambient-env-seed';
import { providerEnvStripSet, stripProviderEnv } from './host-env-allowlist';
import { ALL_TIER_ENV_KEYS } from './sdk-model-service';

/** A child environment: positive only, ready to hand to a spawner. */
export type ChildEnv = Record<string, string>;

/**
 * Which ambient names step 2 may restore, given what the resolution set.
 *
 * Step 2 exists to put the **user's own** values back after step 1 removed
 * every provider name. But "the user's own" is not the same as "safe to pair
 * with whatever Ptah just resolved", and two groups must be withheld:
 *
 * 1. **Provider credentials** (`PROVIDER_CREDENTIAL_ENV_VARS`) — if the
 *    resolution declares *either* spelling, neither may come from the
 *    ambient seed. They are mutually exclusive, so a child holding a
 *    resolved `ANTHROPIC_AUTH_TOKEN` and an ambient `ANTHROPIC_API_KEY` lets
 *    the SDK's own precedence pick the backend.
 *
 * 2. **The route** (`ANTHROPIC_ROUTING_ENV_VAR`) — withheld only when the
 *    resolution sets a route **of its own**, and a declared route also
 *    withholds both credentials. That second half is what closes the
 *    disclosure: a Z.ai or OpenRouter route (`ANTHROPIC_BASE_URL` +
 *    `ANTHROPIC_AUTH_TOKEN`), an Ollama Cloud route, or any future
 *    route-only resolution cannot carry the user's shell
 *    `ANTHROPIC_API_KEY` along to ollama.com or api.z.ai. Ptah has pointed
 *    the child at a specific host, and the user's credential was not issued
 *    for that host. This is the credential-disclosure class of
 *    `research-report.md` §3.3, which the #1719 hotfix closed on the
 *    strategy side; step 2 must not reopen it on the composition side.
 *
 *    Keeping the route conditional is what preserves **O-7**. A direct
 *    Anthropic resolution sets `ANTHROPIC_API_KEY` and no base URL, so the
 *    user's own `ANTHROPIC_BASE_URL` still routes it — their corporate
 *    gateway, dialled with the key Ptah holds, exactly as `buildSafeEnv`
 *    does today by letting the host value through when `authEnv` sets none.
 *    Withholding the whole identity group unconditionally would have broken
 *    that, which is a capability removal and not PR-1's to make.
 *
 *    The pair also preserves `clearLeakedProviderIdentity`'s semantics
 *    rather than removing a capability: that helper blanked every ambient
 *    identity key an override did not itself set, and an override that set a
 *    base URL is precisely the case where the route is withheld here. It is
 *    also why the plan can call the strip base "strictly stronger" than the
 *    old conditional blanker — true only with these rules.
 *
 * 3. **Tier mappings** (`ALL_TIER_ENV_KEYS`) — when the resolution declares
 *    **at least one** tier value of its own, its own tier mapping governs
 *    the whole group (D-057). An ambient `ANTHROPIC_DEFAULT_HAIKU_MODEL`
 *    describes a *different* provider's catalogue, and letting it win is the
 *    TASK_2026_180 R7 failure mode that `buildProviderTierValues` exists to
 *    prevent, so a partial declaration cannot be completed from another
 *    provider's exports. But a resolution that declares **no** tier value at
 *    all — direct Anthropic, where `buildTierEnvDefaults` returns `{}` on
 *    purpose so the CLI is not pinned to Ptah's hardcoded defaults — has
 *    expressed no opinion, and withholding here would silently stop
 *    honouring the user's own tier exports (D-055 part 1, a capability the
 *    user kept). The legacy `buildLaneEnv` blanked all of these
 *    unconditionally, so withholding them whenever the resolution declares
 *    any of its own is parity with that, without going further.
 *
 * When the resolution is **empty** — Claude OAuth, the Claude CLI, Codex,
 * the native-session providers — nothing is withheld. That is what keeps the
 * user's own gateway and their third-party keys flowing (O-7 and O-5, both
 * refused removals): Ptah has declared no route, so there is nothing for the
 * ambient values to conflict with.
 */
function ambientNamesWithheld(
  resolved: ResolvedProviderEnv,
  platform: NodeJS.Platform,
): ReadonlySet<string> {
  const fold = (name: string) =>
    platform === 'win32' ? name.toUpperCase() : name;
  const withheld = new Set<string>();
  const resolvedNames = new Set(Object.keys(resolved.vars).map(fold));
  if (resolvedNames.size === 0) return withheld;
  const declaresRoute = resolvedNames.has(fold(ANTHROPIC_ROUTING_ENV_VAR));
  // Either credential spelling withholds both: they are mutually exclusive.
  // A declared ROUTE withholds them too — Ptah has pointed this child at a
  // specific host, and the user's credential was not issued for it.
  if (
    declaresRoute ||
    PROVIDER_CREDENTIAL_ENV_VARS.some((n) => resolvedNames.has(fold(n)))
  ) {
    for (const name of PROVIDER_CREDENTIAL_ENV_VARS) withheld.add(fold(name));
  }
  // The route itself is withheld only when the resolution declares one, so a
  // direct Anthropic key still honours the user's own gateway (O-7).
  if (declaresRoute) withheld.add(fold(ANTHROPIC_ROUTING_ENV_VAR));
  // A provider that declares any tier mapping owns the whole mapping (D-057);
  // a provider that declares none (e.g. direct Anthropic) expresses no
  // opinion, so the user's own tier exports must keep flowing (D-055 part 1).
  const declaresAnyTier = ALL_TIER_ENV_KEYS.some((name) =>
    resolvedNames.has(fold(name)),
  );
  if (declaresAnyTier) {
    for (const name of ALL_TIER_ENV_KEYS) withheld.add(fold(name));
  }
  return withheld;
}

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
  // `values` itself can hold two casings of one name when it comes from a
  // plain object rather than from `process.env` (which Windows keeps
  // case-insensitive). Writing both would leave the child's own resolution
  // order to decide, so the last one wins here and the others are dropped.
  const applied = new Set<string>();
  for (const [key, value] of entries) {
    const folded = fold(key);
    if (applied.has(folded)) {
      for (const existing of Object.keys(base)) {
        if (fold(existing) === folded) delete base[existing];
      }
    }
    applied.add(folded);
    base[key] = value;
  }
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
  // ...except the names that cannot safely be paired with what the
  // resolution declared. See `ambientNamesWithheld` — without this, a user's
  // shell Anthropic key reaches a resolved third-party endpoint.
  const withheld = ambientNamesWithheld(resolved, platform);
  const ambient: ChildEnv = {};
  for (const [key, value] of Object.entries(ambientSeed.values())) {
    const folded = fold(key);
    if (!strip.has(folded) || withheld.has(folded)) continue;
    ambient[key] = value;
  }
  applyOver(child, ambient, platform);
  // 3. Ptah's value for THIS scope wins.
  applyOver(child, resolved.vars, platform);
  return child;
}

/** A user's own `ANTHROPIC_BASE_URL` that step 2 restores into a child. */
export interface AmbientRoutingNotice {
  readonly variable: typeof ANTHROPIC_ROUTING_ENV_VAR;
  /** Host only (B15); `null` when the value is not a URL. */
  readonly host: string | null;
  readonly source: 'user-shell';
}

/**
 * Whether {@link composeChildEnv} restores the user's own
 * `ANTHROPIC_BASE_URL` for this resolution, and to which host.
 *
 * The visible half of D-016: an ambient gateway can carry Ptah's traffic
 * (O-7, kept by the user), so the fact is reported rather than silent. This
 * only **describes** the composition; it never removes or rewrites the
 * value, and the composed env still carries it in full.
 */
export function ambientRoutingNotice(
  ambientSeed: AmbientEnvSeed,
  resolved: ResolvedProviderEnv,
  platform: NodeJS.Platform = process.platform,
): AmbientRoutingNotice | null {
  const value = ambientSeed.value(ANTHROPIC_ROUTING_ENV_VAR);
  if (!value) return null;
  const fold = (name: string) =>
    platform === 'win32' ? name.toUpperCase() : name;
  if (ambientNamesWithheld(resolved, platform).has(fold(ANTHROPIC_ROUTING_ENV_VAR))) {
    return null;
  }
  return {
    variable: ANTHROPIC_ROUTING_ENV_VAR,
    host: baseUrlHost(value),
    source: 'user-shell',
  };
}

const reportedAmbientRoutes = new Set<string>();

export function shouldReportAmbientRouting(notice: AmbientRoutingNotice, scope: string): boolean {
  const key = JSON.stringify([scope, notice.host]);
  if (reportedAmbientRoutes.has(key)) return false;
  reportedAmbientRoutes.add(key);
  return true;
}

export function resetReportedAmbientRoutesForTests(): void {
  reportedAmbientRoutes.clear();
}

/** Describe the inherited base without claiming it is the final route. */
export function describeAmbientRouting(
  notice: AmbientRoutingNotice,
  scope: string,
): string {
  return `The ${scope} carries ${notice.variable} from the user's shell ` +
    `(${notice.host ?? 'unparseable host'}) unless the child sets its own route.`;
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
