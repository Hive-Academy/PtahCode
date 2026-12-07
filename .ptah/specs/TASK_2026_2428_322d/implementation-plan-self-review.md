# Orchestrator self-review — implementation-plan.md

Reviewer: orchestrating session (Claude, same family as the plan's author — this is **not** the
independent cross-side review, which is `implementation-plan-review.md`). This is the acceptance
step the orchestration skill assigns to me and cannot be delegated.

**Overall: I accept the plan, subject to the two findings below being folded in before
implementation starts.** Neither is a reason to re-plan; both are gaps in *acceptance criteria*,
not in the design.

## What I verified and accept

| Claim | Verdict |
| --- | --- |
| `Exact<keyof AuthEnv, AuthEnvKey>` makes drift a compile error both ways | **Correct.** Mutual `extends` with tuple-wrapping to defeat distribution; assigning `true` fails when either direction is `never`. |
| `AuthEnv` is 15 keys (3 credential + 12 tier) | **Correct**, and it corrected my own research, which said 18. Verified against `auth-env.types.ts:6-37`. |
| `AUTH_ENV_VARS` ∪ `ALL_TIER_ENV_KEYS` = all 15, so no live cleanup gap | **Correct.** `CHAT_AUTH_KEYS` is `[3 literals, ...ALL_TIER_ENV_KEYS]` (`provider-auth-resolver.ts:68-73`). |
| `llm:setApiKey`'s global write is not load-bearing | **Correct.** `:420` stores to secret storage, `:426` awaits `persistToAuthSecrets` (`:457-470`) which writes the carriers `api-key.strategy.ts:471`/`:575` read. |
| `ResolvedProviderEnv` must be a frozen plain object, not a class | **Correct reasoning.** It crosses the off-thread worker message boundary (`off-thread-process-spawner-source.ts:313`) where a prototype is lost. |
| Keeping the `AuthEnv` interface rather than deriving it from a tuple | **Correct.** `auth-env.types.ts:25-33` is the only record that `_SUPPORTED_CAPABILITIES` is an allowlist overriding the SDK's own detection; a mapped type discards that JSDoc. |
| Proxy count must stay keyed by provider, not scope (R4) | **Good catch by the plan.** Per-scope resolution could otherwise multiply live OAuth proxies. |
| B2's allowlist is a union, not an intersection | **Correct**, and the right call for the outage risk. |

## SR-1 — **Serious.** B9's acceptance criterion only asserts the negative

`## Batch breakdown` → B9 ("Narrow the lane base envs").

B9 is the largest narrowing in the plan: every ACP lane and every `spawnCli` lane goes from the
**full host environment** (`lane-acp-spawn.ts:20-22`, `cli-adapter.utils.ts:328`) to the ~42-name
`hostEnvAllowlist()`. Its acceptance criterion is:

> with `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `OPENROUTER_API_KEY` and `GEMINI_API_KEY` all
> set in a fake host env, neither `laneAcpBaseEnv()` nor `spawnCli`'s computed env contains any of
> them unless `options.env` supplied it.

That is entirely a **negative** assertion. Nothing asserts that the platform keys a lane actually
needs are still **present**. B2's positive guard (`buildSafeEnv`'s output is a superset of today's)
does not cover B9, because `buildSafeEnv`'s callers already had an allowlist — the lane paths did
not.

This is precisely the failure mode the plan's own R1 names as most likely ("silent in a unit test
and fatal in Electron"), and B9 is the batch where it bites, yet B9 has no test for it.

**Required before B9**: add a positive acceptance criterion — for each lane base builder, assert
that every key in a recorded "known-needed platform set" is present given a realistic Windows host
env. Derive that set from what the lanes receive today, not from the allowlist being introduced
(otherwise the test is circular).

## SR-2 — **Serious.** Provider home/config-dir variables are unclassified, and `SYSTEMDRIVE` is missing

B2's contract states the invariant as "**no provider-auth or provider-identity name may ever
appear**" on the allowlist. That leaves a category unassigned: provider **config-location**
variables, which are neither credentials nor identity, and which lane children legitimately read.

Concretely: `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `KIMI_CODE_HOME` and the antigravity
home var. These are read host-side at `provider-owner.resolver.ts:648` (`GROK_HOME`) and `:650`
(`KIMI_CODE_HOME`), and at `usage-source-registry.ts:12` (`CLAUDE_CONFIG_DIR`) — and the lane's own
vendor CLI reads its own variant to find its config. Under B9 they are dropped from every lane env.

**Consequence if unaddressed**: a user who sets `KIMI_CODE_HOME` or `GROK_HOME` to a non-default
location keeps working today and silently loses that config after B9 — the lane looks in
`~/.kimi-code` instead. That is a silent capability regression, and it is **not in
`parity-inventory.md`**.

The codebase already shows the correct pattern: the Codex app-server filters *everything* and then
adds `CODEX_HOME` back explicitly (`codex-app-server-process.ts:273`). So the rule should be: these
variables are **never** on the shared host allowlist, and each lane passes its own home variable
explicitly through `options.env`. The plan needs to say that per lane, and the parity inventory
needs a row per variable.

Separately, B2's listed additions are `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`,
`SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`, `PATHEXT`, `TZ`, `COLORTERM` — but
research E.1 names **`SYSTEMDRIVE`** as certified-only and absent from `buildSafeEnv`, and it is
not in B2's list. Verified against `build-safe-env.ts:50-81`: `SYSTEMDRIVE` is indeed absent.
Add it, and re-derive the union mechanically from both source lists rather than by hand, since a
hand-copied union is the same failure mode the plan's own key-set section exists to prevent.

## Minor

- **SR-3.** B10's acceptance ("at most 13 entries") hard-codes the current Codex allowlist size. If
  B2 legitimately grows the Codex list, that assertion fails for a correct change. Assert against
  the shared anchored regex only, not a count.
- **SR-4.** The plan says B6 "no longer closes a credential leak" after #1719. True, but B6 still
  deletes `process.env['ANTHROPIC_API_KEY']` at `api-key.strategy.ts:433` — which is the behaviour
  that destroys a variable the *user* set. Worth stating as a user-visible improvement in B6's
  acceptance, since `parity-inventory.md` user-impact row 4 already promises it.

## Items I deliberately did not treat as defects

- The plan keeps the unused `AcpSpawnEnv.remove` hook rather than deleting it, diverging from my
  research §6.5. Its reasoning — with an allowlist base there is nothing left for a profile to
  remove, so adding a list would be speculative, and deleting a correct tested 6-line hook buys
  nothing — is sound. Accepted.
- R5's blast radius is a grep, not a graph, because `ptah_get_dependents` never finished. The plan
  states this plainly and instructs re-running it before B14. Carrying a measured uncertainty
  forward is the correct behaviour, not a defect.
- R7 concedes the plan may not explain the user's original symptom. Also correct to state.
