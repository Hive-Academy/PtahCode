# Cross-side review — implementation-plan.md
**Reviewer**: Claude CLI lane, Sonnet 5.5  ·  **Date**: 2026-12-07
**Verdict**: REVISE

## Summary
The diagnosis is sound and most `file:line` citations are accurate. The plan is not safe to implement as written. Its central move is replacing `{ ...process.env }` with a ~42-name platform allowlist. The plan sizes that allowlist only against *platform* keys, so it never asks what a user's own ambient env is for. Three consumers rely on that env: the Claude chat/one-shot child (A1/A3), the opencode and pi lanes, and the other provider CLI lanes. The result would be silent capability regressions that no spec in the plan would catch. The batch order also has a hole: B6, B8 and B11 need a per-scope carrier that B14 delivers last. The single biggest risk is B11 plus B9: they silently strip the host env that the Claude agent's own tool calls, user MCP `${VAR}` expansion, Bedrock/Vertex and custom `CLAUDE_CONFIG_DIR` users depend on. The parity inventory does not mention any of these. The Open decisions (O-1a, O-1b, O-1c, O-2, O-3) remain the user's call. I chose none of them and approve no removal.

## Blocking defects

**BD-1 — A1/A3 allowlist strips the user's ambient env from the Claude child and everything it spawns.**
- Today the chat child gets `{ ...process.env, ... }` (`sdk-query-options-builder.ts:2014`). The one-shot child gets the same (`sdk-query-runner.service.ts:784`).
- That env is inherited by the CLI's Bash tool, by user stdio MCP servers, and by the CLI itself.
- The plan's A1 mitigation (`## Per-spawn-path migration table`, row A1) adds only proxy/cert/`PATHEXT`/`TZ`. It misses at least:
  - `CLAUDE_CONFIG_DIR`: an ambient-OAuth user with a custom config dir would silently land on `~/.claude`.
  - `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` and the matching `AWS_*` / `ANTHROPIC_VERTEX_*` / `CLOUD_ML_REGION` variables.
  - Other `CLAUDE_CODE_*` tuning keys, `ENABLE_TOOL_SEARCH`, `MAX_THINKING_TOKENS`.
  - `SSH_AUTH_SOCK`, `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_TOKEN`, `AWS_*`, `GIT_*`: the agent's `git push`, `gh`, `aws` and `npm publish` would stop authenticating.
  - `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` (read from host env at `:2022`).
  - `USERNAME`, `USER`, `LOGNAME`, `COMPUTERNAME` (on the certified list but not on `buildSafeEnv`).
- The certified list deliberately omits all of these, because a *named* route must not carry them. That is the opposite of what the ambient route needs. Using the certified list as the model for the ambient path is the flaw.
- `parity-inventory.md` has no row for any of this. The only MCP row is the gateway stdio child (A21).
- Fix: make A1/A3 explicitly *denylist/credential-key strip* (remove `AUTH_ENV_KEYS` and `ANTHROPIC_*`), or add a named parity row for each capability above and an explicit user decision. Do not move A1/A3 to an allowlist in this task unless the user approves the capability loss.

**BD-2 — B9 breaks opencode and pi, and creates a new false sign-in.**
- `opencode-cli.adapter.ts:121-131` and `pi-cli.adapter.ts:122-131` list nine and eight ambient provider keys: `OPENAI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, and so on.
- Both adapters read `process.env` *in-process* to decide "signed in" (`opencode-cli.adapter.ts:690`, `pi-cli.adapter.ts:487`).
- After B9, the child gets only the allowlist, but detection still reads the host. A user with `OPENAI_API_KEY` exported would see "signed in" and then get an auth failure at runtime. That is a worse version of the defect B7 claims to cure.
- The plan only names `OPENROUTER_API_KEY` / `Z_AI_API_KEY` (A17/A18 rows say "intended"). Neither this loss nor the other keys are in the user-gated `remove-proposed` list.
- Fix: either keep these lanes' user-owned provider keys flowing (a per-lane allowlist extension that includes the lane's own provider keys but still excludes `ANTHROPIC_*` and Ptah-owned keys), or add parity rows, change detection to match the child's env, and send it to the user as a removal.

**BD-3 — deleting `llm-rpc-app.handlers.ts:423` removes the only path that delivers a Ptah-stored OpenRouter/Z.ai key to opencode/pi.**
- The plan calls the write "redundant for auth" and a "false sign-in" (`parity-inventory.md` correction 5; B7).
- It is redundant for the *Ptah SDK strategies*, which read secret storage.
- But opencode/pi children inherit the host env, and nothing else puts `OPENROUTER_API_KEY` into their env (grep of both adapters: the name appears only in the detection list). The write is therefore what makes a key the user typed into Ptah work in those lanes.
- B7 plus B9 removes that silently. Correction 5 says it is "behaviour-preserving", which is true only for the SDK path.
- Fix: audit the opencode/pi spawn env for how a Ptah-stored key would be passed. If none exists, B7 is a capability removal for the user. Give it a parity row and an O-2 entry, or have the lane read the stored key and pass it in `options.env`.

## Serious concerns

**SC-1 — Batch order: the tree is not green or functional after B6, B8, B11.**
- B6 drops `AuthConfigureContext.authEnv` (`auth-strategy.types.ts:59`) and changes `IAuthStrategy.configure` to return values.
- `AuthManager` is not in B6's write set. It still passes `authEnv: this.authEnv` (`auth-manager.ts:308-313`) and ignores the return. That is a type error (excess property), or, if made to compile, no env reaches the chat child. The singleton is never populated.
- B8 says tier values land "in the scope's resolved env". B8 depends only on B5/B6, but the per-scope carrier does not exist until B14.
- B11 calls `resolve(scope)` in the chat path while configuration still runs through the singleton `AuthManager`, which is how the proxy gets started. See SC-4.
- B14 is where the two halves reconnect. B6/B8/B11 cannot be green independently.
- Fix: either keep the singleton as a compatibility carrier through B11 and have B6 return *and* write it, or merge B6/B8/B11/B14 into one atomic batch with an internal order. The current B6 "Contract" ("verified safe to ship before B11") only argues about the global write and ignores the return-value change.

**SC-2 — Precedence rule 5 contradicts the hotfix baseline and pre-decides O-1a.**
- Rule 5 and the worked example "Anthropic-compatible direct (no proxy)" say the ambient seed is "never for a third-party provider (the hotfix establishes this)".
- The plan's own `## Baseline and sequencing` says the hotfix *keeps* `envSnapshot?.[authEnvVar]` for third parties (the openclaw/headless flow), and O-1a option (i) keeps it.
- So the rules as written remove a capability the hotfix preserved. They also settle a decision the plan reserves for the user.
- Fix: rewrite rule 5 as "ambient seed per O-1a" and make the worked example match whichever baseline is kept.

**SC-3 — The 6 rules do not decide several real inputs.**
- The most common configuration has no worked example: Claude CLI ambient login (the `claudeCli` auth method, no named account). The result must be `vars = {}` plus a host `CLAUDE_CONFIG_DIR` passthrough. Rule 3 or 4 might match, or rule 1 or 5. The plan does not say.
- Rule 4 ("scope declares no provider of its own") has no definition for `chat-session` or `lane` scopes. Those `AuthScope` kinds carry no provider field.
- Rule 5 says "only for direct Anthropic". A direct-Anthropic profile with no stored key, ambient seed present, and `authMethod` = `claudeCli` can match 3, 4 and 5 at once.
- Rule 1 says the resolver is not consulted. Today the one-shot path also applies `authEnvOverride` ahead of the singleton (`sdk-query-runner.service.ts:710`). It is unstated whether a named route plus a one-shot override is possible.
- Fix: define each scope kind's "declared provider" source. Add worked examples for ambient Claude CLI login and for each of rules 2, 4 and 6.

**SC-4 — "Resolver is pure with zero `process.env`" is false, and proxy start is unaccounted for.**
- `provider-auth-resolver.ts:517` is `const base = { ...process.env }` inside `buildLaneEnv`. The plan (`## Codebase evidence`, B5 contract, `parity-inventory.md` section G) says "669 lines with zero `process.env` references". Grep shows code at `:517` plus comment hits.
- B5's acceptance ("module contains no `process.env` write") is weaker than the claim and the planned structural test must exclude `:517`, which the plan retires but does not list in B5's write contract.
- Separately: the plan makes `resolve()` "pure" yet the proxy-provider example says "strategy starts the translation proxy" (a side effect, a socket, a lifecycle). Rule 3 resolves via secret storage. R4's mitigation ("reuse per-provider proxy binding") applies to B5, but B5 does not say who calls `configure`.
- Fix: correct the claim, state the proxy-start owner, and specify how `resolve()` returns a proxy URL without starting one, or split resolve (pure) from ensure-proxy (effectful).

**SC-5 — O-3's PR grouping is not self-contained.**
- PR-2 includes B12 but B12 "Depends on: B11", and B11 is in PR-3.
- PR-2 includes B10, whose allowlist is the 12-name A20 list. That list lacks the proxy and cert names B2 says every consumer needs. B10 therefore regresses the Codex usage probe for corporate-proxy users, in contradiction to B2.
- PR-2 "closes #1715" while the chat child (B11, PR-3) still spreads host env. That is fine only if no global write survives. B8's tier writes (PR-3) still do (`provider-models.service.ts:858` etc.), so PR-2 does not close the issue.
- Fix: move B12 to PR-3 and B8 to PR-2, or restate what PR-2 closes. Add the proxy/cert names to B10's list.

**SC-6 — Windows case handling in `hostEnvAllowlist()` is unspecified, and it is the one place that cannot fail.**
- `buildSafeEnv` reads keys by name through the case-insensitive Windows `process.env` accessor. The A20 filter upper-cases keys on win32 (`codex-app-server-process.ts:263`).
- `{ ...process.env }` on Windows yields the real casing (`Path`), and `buildAcpSpawnEnv` folds case (`acp-spawn-env.ts:25-26`).
- An implementation that filters `Object.entries(process.env)` against an upper-case set without folding would drop `Path`, the first and fatal failure on Windows Electron.
- B2's acceptance does not test mixed-case input.
- Fix: specify that `hostEnvAllowlist()` matches case-insensitively and emits the original key, and add a mixed-case test.

**SC-7 — B14 is too large to be one batch.**
- It touches `auth-manager.ts`, the port, two DI token files, the Electron DI composition and `expected-resolvable.ts`, and the plan says 44 non-spec files reference `AuthEnv`.
- The plan states the dependents graph never finished building (R5), so the blast radius is unmeasured.
- Fix: split by library, or run `ptah_get_dependents` before accepting the plan and list the files per sub-batch.

## Moderate / minor

- **Type claim (Moderate).** The `Exact<keyof AuthEnv, AuthEnvKey>` assertion is valid and does make drift a compile error in both directions. `AuthEnv` has no index signature, so `keyof` is the literal union, and both conditional branches resolve to `never` on mismatch, which makes `= true` fail. Two caveats:
  - `const _authEnvKeysAreExhaustive` is an unused local. Under `noUnusedLocals` or the lint rule it is itself an error. `export` it, or use a `satisfies` form.
  - The plan also claims a compile-time "`ALL_TIER_ENV_KEYS ⊆ AUTH_ENV_KEYS`" assertion. `ALL_TIER_ENV_KEYS` is already typed `ReadonlyArray<keyof AuthEnv>` (`sdk-model-service.ts:174`), so that assertion is vacuously true once `Exact` holds. It adds nothing.
  - The tuple is not checked for duplicates, which the plan's `length === 15` test partly covers.
- **Test list (Moderate).** `lane-acp-spawn.spec.ts:54-58` asserts the host env *passes through* (`PTAH_LANE_ENV_SPEC: 'host'`). It must be rewritten with B9 and is not in the plan's "Rewrite" list. The `PTAH_LANE_ENV_SPEC` UNCONFIRMED item is resolved: it is only that spec fixture.
- **Moderate.** `sdk-model-service.ts:105-117` is cited for `NATIVE_CLAUDE_AUTH_ENV`; the doc comment starts at `:101` and the const at `:110`. Cosmetic.
- **Moderate.** "36 of ~40 spawn paths copy the host env wholesale" (Defect 2) is not checked by this review. The 12-name A20 filter and its `CODEX_HOME` claim are accurate.
- **Minor.** Defect 3 mentions `activeStrategy` at `:80`, correct. The plan's cite of `AUTH_ENV_VARS` as "false single source" matches `auth-manager.ts:64-69`.

## Citation spot-check
Checked against the worktree (pre-hotfix source). OK means the cited lines say what the plan claims.

| Cite | Result |
| --- | --- |
| `auth-manager.ts:131-134` `getAuthEnv` returns singleton | OK |
| `auth-manager.ts:64-69`, `:80`, `:87` | OK |
| `auth-manager.ts:265-269`, `:308-313` | OK (pre-hotfix: direct `process.env` reads) |
| `lane-acp-spawn.ts:20-22` | OK |
| `cli-adapter.utils.ts:328`, `:373-377` | OK |
| `build-safe-env.ts:50-81` (32 names), `:82` | OK |
| `claude-certified-launch.ts:14-62` (47 names) | OK |
| `acp-spawn-env.ts:13-14`, `:28`, `:36-41` | OK |
| `codex-app-server-process.ts:267-271` (12 names), `:273` | OK |
| `sdk-query-options-builder.ts:1396-1398`, `:2014-2032` | OK |
| `sdk-query-runner.service.ts:710-714`, `:783-798` | OK |
| `mcp-servers-delivery.ts:151-153`, `:155`, `:187` | OK |
| `api-key.strategy.ts:431-433` | OK (`:428-430` set `authEnv` incl. `ANTHROPIC_API_KEY = ''`, as the plan says) |
| `auth-strategy.types.ts:58-59`, `:67-71` | OK |
| `auth-env.port.ts:28-49` | OK |
| `provider-auth-resolver.ts:68-73`, `:516-522` | OK |
| `provider-auth-resolver.ts` "zero `process.env`" | **WRONG** — real read at `:517` |
| `sdk-model-service.ts:132-136`, `:148-171`, `:174-181`, `:229-232` | OK |
| `sdk-model-service.ts:105-117` | Off by 4-9 lines (see Moderate) |
| `codex-account-usage.service.ts:659` | OK |
| `llm-rpc-app.handlers.ts:423` | OK |
| `opencode-cli.adapter.ts:124`, `pi-cli.adapter.ts:130` | OK (but both lists are longer than the plan's two names) |
| `lane-acp-spawn.spec.ts:56` | OK, and it is a fixture |

## Parity gaps
Each is a capability that works today and is missing from `parity-inventory.md`, or marked `keep`/`move` when the design changes it.

1. **Claude agent's own tool subprocesses** (Bash tool, git/gh/aws/ssh credentials) inherit the host env in A1/A3. Missing row; the design changes it (BD-1).
2. **User stdio MCP servers and `${VAR}` expansion in `.mcp.json` / settings**, resolved from the child's env. Missing row; the MCP rows cover only the Ptah gateway stdio child.
3. **Ambient `CLAUDE_CONFIG_DIR` and Bedrock/Vertex/AWS env for the ambient Claude route.** Missing row.
4. **opencode and pi ambient provider keys** (OpenAI, Groq, Mistral, DeepSeek, xAI, Gemini, Google). Row for A17/A18 mentions only OpenRouter, marked `move`. Should be `remove-proposed`.
5. **opencode and pi sign-in detection** reading host `process.env` while the child no longer sees it (BD-2). Not covered.
6. **Ptah-stored OpenRouter/Z.ai key reaching opencode/pi via the `llm:setApiKey` global** (BD-3). Row says `move`, "behaviour-preserving".
7. **Custom `GROK_HOME` and `KIMI_CODE_HOME`.**
   - They are absent from B2's allowlist.
   - `provider-owner.resolver.ts:648,650` reads them from `process.env` for quota, and `kimi-native-turn-usage.ts:85` reads `KIMI_CODE_HOME` from the lane `baseEnv`.
   - After B9 the child and Ptah's quota/usage capture could point at different directories, or the child loses the user's custom home and its login. Missing row.
8. **Copilot lane host tokens** (`GH_TOKEN`, `GITHUB_TOKEN` and similar): the plan says "`vars = {}`; they use their own `/login`", but a user authenticated through env today would lose it. Not verified in code. Confirm per vendor.
9. **Codex usage probe** loses proxy/cert vars under the 12-name list (SC-5). `keep`/`move` row does not say so.
10. **`CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` host value** read at `sdk-query-options-builder.ts:2022` and `build-safe-env.ts:85`; behaviour depends on it reaching `composeChildEnv`. No row.

## Lane-introduced constraints
- None of the review lane's edits touched source. I made no check runs.
- The coordinating agent should run, after revising the plan, at least: `npm run verify -- --related -p @ptah-extension/shared` for B1, and a `ptah_get_dependents` graph pass on `libs/shared/src/lib/types/auth-env.types.ts` before B14 is sized.
- Verify commands per batch are correctly scoped per `CLAUDE.md` (explicit `-p` lists, no workspace-wide, no `build`). B1's typecheck list names projects B1 does not change, which is harmless. B9's list adds `acp-runtime` with no edit in it, harmless. `ptah-electron` in B14/B15 is the right project name only if it matches `apps/ptah-electron/package.json`; I did not verify that name.

## What I could not verify
- Whether any opencode, pi, copilot or grok lane gets provider auth another way (`options.env` set by a caller outside `cli-adapters/`). BD-2/BD-3 depend on none doing so. I checked the adapter files and the utils only.
- Whether copilot, grok and kimi read host-env tokens at all (parity gap 8).
- The count "36 of ~40" spawn paths and the claim that all ~213 `AuthEnv` references are in 44 non-spec files.
- The hotfix (PR #1719) content. This worktree is pre-hotfix, so the plan's post-hotfix statements about `captureAmbientAuthEnv`, `ambientAuthEnv` and `:594-597` could not be checked against source.
- The Electron DI phase layout and `expected-resolvable.ts` (the plan itself marks these `Assumption`).
- Whether the SDK `sdk.mjs:171` behaviour (supplied `options.env` replaces `process.env`) holds. I did not open `node_modules`; the claim is plausible and the plan cites it.

## Open decisions
O-1a, O-1b, O-1c, O-2 and O-3 stay with the user. I do not choose among them and I approve none of the proposed capability removals. This review only reports that BD-1 to BD-3 are capability losses that the plan does not currently list for the user to decide.
