# Implementation Plan — TASK_2026_2428_322d

Redesign provider auth env scoping without global `process.env` writes.
Issue **#1715** — "Provider auth env leaks keys globally and to third-party providers"
(retitled, severity corrected).

**Worktree**: `C:\projects\PtahCode\.claude-worktrees\refactor-provider-auth-env-scoping-44b61cc3d077`
**Base**: `2b876f45ca` · **Companion**: `parity-inventory.md` (read it first; it is the
no-capability-lost contract this plan is built against).

> [!IMPORTANT]
> ## Status: GATE 2 PASSED — APPROVED FOR IMPLEMENTATION, blocked only on B0
>
> **Every open decision is settled** (`decisions.md` D-012..D-020, source: *user, via parent
> session*). Approved as a **staged series of three PRs**:
> **PR-1** = B1, B2, B4, B5 · **PR-2** = B6, B7, B8, B9, B10 · **PR-3** = B11, B12, B14a-e, B15.
>
> | Decision | Outcome |
> | --- | --- |
> | O-1a | **(ii)** explicit per-provider opt-in |
> | O-1b / O-1c | **(i)** / **(i)** — and O-1b is widened to the whole strip set by **D-017** |
> | O-2 | **2 of 6 removals approved** (`clearAll*EnvVars`, `clearLeakedProviderIdentity`); **4 refused** |
> | O-3 | **three staged PRs** |
> | O-5 / O-7 | **refused** — ambient `ANTHROPIC_API_KEY` and the user's own `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` **keep flowing** |
> | O-6 | **positive fix**, in the **same PR** as the `:423` deletion |
>
> **Two consequences that change the design, not just its status:**
> 1. **The strip model is now PROVENANCE-based, not name-based** (D-016). Only values *Ptah*
>    resolved or wrote for another provider or scope are removed; the user's own survive, restored
>    from the captured ambient seed. **`## Two env models` holds the authoritative composition — read
>    it before any batch.**
> 2. **B13 and B16 are UNSCHEDULED** (removals #3 and #4 refused), and **precedence rule 6 keeps
>    today's ambient fallback** rather than refusing.
>
> **BLOCKED: B1 must not start** until the user's **#1719 merge notice** arrives and this branch is
> **rebased onto `main`** (D-020 + reviewer input R5). #1719 is taking one further fix (remove-key
> must invalidate the ambient capture). Documentation is updated; **no source file is touched yet.**
>
> Reviewer input from a peer coordinator (R1-R5) is recorded as **input, not approval** (D-019) and
> applied where consistent with the decisions above — R1 **only** together with D-017.

**Revision: 3** — Gate 2 decisions applied. Revision 2 was the cross-side-review response; see
`## Revision 2 — what changed and why` immediately below, and `plan-revision-2-report.md` for the
finding-by-finding disposition of that round.

---

## Revision 2 — what changed and why

Revision 2 folds in the independent cross-side review (`implementation-plan-review.md`, verdict
REVISE: BD-1..BD-3 blocking, SC-1..SC-7 serious, Moderate/minor, 10 parity gaps), the
coordinator's own verified notes (`review-fold-in-notes.md`, SR-1..SR-5 plus a baseline
correction) and the orchestrator self-review (`implementation-plan-self-review.md`).

**This is a revision, not a rewrite.** Where a claim changed, the old reasoning is kept in place
with a `**corrected:**` note so the next agent cannot reopen it blindly. Every surviving
`file:line` is unchanged unless the citation itself was wrong.

| Id | What changed | Where |
| --- | --- | --- |
| **R-A / BD-1** | **The central model is now two models, not one.** Ambient/inherited paths use a **STRIP (denylist)** base — host env minus an explicit provider strip set — instead of the ~42-name platform allowlist. The strict allowlist survives **only where one exists today**. This is a return to the task's original direction (child env = base-minus-provider-vars + resolved env) and it makes BD-1's capability losses disappear without needing a user approval. | new `## Two env models` (below `## Target architecture`); `## Target architecture` piece 4 + diagram; migration rows A1, A3, A10, A11; B2, B9, B11 |
| **R-B / BD-2** | The strip model is stated as the **resolution of BD-2**: user-owned third-party provider keys keep reaching opencode/pi, so `opencode-cli.adapter.ts:690` / `pi-cli.adapter.ts:487` detection stays consistent with the child env and no false sign-in is created. A new B9 acceptance test asserts detection and child env agree over `opencode-cli.adapter.ts:121-131`. `ANTHROPIC_API_KEY` **is** stripped (Ptah-owned); that one consequence is a real loss → new **O-5** + a parity row. | `## Two env models`; B9 Accept; O-5 |
| **R-C / BD-3** | **B7 is no longer a bare deletion.** Verified: nothing else delivers a Ptah-stored OpenRouter/Z.ai key into an opencode/pi child, so deleting `llm-rpc-app.handlers.ts:423` alone **is** a capability removal. B7 now deletes the global write **and** threads the stored key into the opencode/pi lanes through `options.env`. The "accept the loss" alternative is new **O-6**. `parity-inventory.md` correction 5's "behaviour-preserving" wording is corrected. | B7; O-6; `parity-inventory.md` correction 5 + rows |
| **R-D / SC-1** | **Batch order fixed so every batch is green.** The `AuthManager` singleton becomes an **explicit compatibility carrier through B11**: B6 both returns the resolved value and writes it into the existing carrier, and `auth-manager.ts` joins B6's write set. B14 is the only batch that removes the carrier. B6's "verified safe to ship before B11" claim is corrected; B8's and B11's dependency notes are fixed. | B6, B8, B11, B14a-e |
| **R-E / SC-2** | Precedence **rule 5 no longer pre-decides O-1a.** It now reads "the ambient seed participates per O-1a — **UNDECIDED**", and the "Anthropic-compatible direct (no proxy)" worked example shows **both branches**. | `## Precedence rules` rule 5; worked examples |
| **R-F / SC-3** | The rules now define the **"declared provider" source per `AuthScope` kind**, add the missing **ambient Claude CLI login** worked example plus examples for rules 2, 4 and 6, resolve the rules 3/4/5 triple-match, and address rule 1 vs the one-shot `authEnvOverride` at `sdk-query-runner.service.ts:710`. | `## Precedence rules`; `### Worked examples` |
| **R-G / SC-4** | **A false claim is corrected in all three places**: `provider-auth-resolver.ts` does **not** have zero `process.env` references — `:517` is a real read inside `buildLaneEnv`. `:517` is added to B5's write contract and B5's acceptance is strengthened to "no `process.env` **reference** at all". The resolver is split into a pure `resolve()` and an effectful `ensureProxy()`, with the proxy-start owner named and R4's mitigation assigned to B5. | `## Codebase evidence`; B5; `parity-inventory.md` §G; R4 |
| **R-H / SC-5** | **PR split fixed**: B12 moves to PR-3 (it depends on B11) and B8 moves to PR-2. What PR-2 closes is restated precisely. B10's allowlist gains the proxy/cert names so it cannot regress the Codex probe for corporate-proxy users. | O-3; B8; B10; B12 |
| **R-I / SC-6** | **Windows case handling specified**: both `hostEnvAllowlist()` and `providerEnvStripSet()` match **case-insensitively** and emit the **original** key casing. A mixed-case acceptance test (`Path` must survive) is added to B2. `buildAcpSpawnEnv`'s real path is corrected to `libs/backend/acp-runtime/src/lib/acp-spawn-env.ts` (fold at `:25-26`). | B2; `## Two env models` |
| **R-J / SC-7** | **B14 is split by library** into B14a..B14e with a file list each; the `ptah_get_dependents` instruction is kept as a hard precondition on sizing. | B14a-e; R5 |
| **R-K / SR-1..SR-5 + baseline** | SR-1 non-circular positive-presence fixture (B9); SR-2 config-home vars as a **third category**, per-lane `options.env` threading, `SYSTEMDRIVE`, mechanically derived union (B2, B9); SR-3 B10's hard-coded count dropped; SR-4 B6's user-visible improvement asserted; SR-5 the removal count is **four**, not five, everywhere; and **PR #1719 is OPEN and unmerged** (head `901698c9c2`), so B0 is a real blocking precondition and each batch's baseline is a **branch**, not `main`. | `## Baseline and sequencing`; B0, B2, B6, B9, B10; O-2 |
| **R-L / Moderate+minor** | `_authEnvKeysAreExhaustive` is `export`ed (it would fail `noUnusedLocals`); the vacuous `ALL_TIER_ENV_KEYS ⊆ AUTH_ENV_KEYS` assertion is dropped (already `ReadonlyArray<keyof AuthEnv>` at `sdk-model-service.ts:174`); a duplicate check is added for the tuple; `lane-acp-spawn.spec.ts:53-59` joins the Rewrite list and `PTAH_LANE_ENV_SPEC` is **RESOLVED**; the `NATIVE_CLAUDE_AUTH_ENV` cite is corrected to doc `:101` / const `:110`. | `## Key set and sanitization`; `## Test strategy`; B1, B9, B11 |
| **Parity gaps 1-10** | Every item in the review's `## Parity gaps` now has a `parity-inventory.md` row. Most resolve to **`keep`** under R-A's strip model rather than needing approval — that is the point of R-A. | `parity-inventory.md` §I |

**Net effect on the user's decision surface**: the number of capability removals needing the
user's approval goes from a claimed five (really **four** after D-011 — SR-5) to **six**: the four
of SR-5, plus the new `ANTHROPIC_API_KEY`-to-opencode/pi loss (**O-5**, row I.5) and the new
ambient-routing loss for lane children (**O-7**, row I.17) — with **one more conditional** on
**O-6** (row I.7). Open decisions go from five (O-1a, O-1b, O-1c, O-2, O-3) to **eight** (plus
O-5, O-6, O-7). Counts are derived from the `remove-proposed` rows, not hand-edited; see
`parity-inventory.md` `## Count` and `plan-revision-2-report.md`.

**What did *not* change, and should not be re-litigated**: the four confirmed defects and their
evidence; the `AuthEnv` = 15 keys correction; the `ResolvedProviderEnv` frozen-plain-object
decision; the "do not unify the certified Claude allowlist" decision; the `AcpSpawnEnv.remove`
keep-the-hook divergence from research §6.5; and the `CLI_CLEAN_ENV` rename-without-alias
decision. Each carries its own evidence in `## Decisions` and the self-review's
`## Items I deliberately did not treat as defects` records why three of them are not defects.

---

## Inputs and constraints

- Requirements used: `context.md`, `decisions.md`, `task.md`, `research-report.md`,
  `research-orchestrator-notes.md`, `research-env-inventory.md`, `research-spawn-paths.md`,
  `CLAUDE.md` (worktree root).
- Corrections applied: two coordinator messages — (1) the real Nx project names, verified against
  each `package.json` `name` field before use; (2) the hotfix scope change, recorded in
  `## Baseline and sequencing`.
- Design handoff used: none (no UI surface in this task).
- Missing decision-critical input: **a reproduction from the user** (which providers, switched in
  which order, what went wrong). Research §4.3 flags this as the one incomplete area. It blocks
  nothing in this plan's architecture — every change here is justified by a code-proven defect —
  but it does block *confirming* that the architecture fixes the user's specific complaint.
  Resolution: the plan's test strategy pins every proven defect; residual unexplained behaviour is
  listed in `## Risks and rollback` as an acknowledged open end.
- **No source file was read-then-assumed.** Every `file:line` below was opened in this session
  unless it carries an explicit `Assumption` label.

### Project names (verified, not guessed)

Verified from the `name` field of each library's `package.json`:
`@ptah-extension/auth-providers`, `@ptah-extension/agent-sdk`,
`@ptah-extension/cli-agent-runtime`, `@ptah-extension/codex-runtime`,
`@ptah-extension/rpc-handlers`, `@ptah-extension/shared`, `@ptah-extension/acp-runtime`.

---

## Baseline and sequencing

The hotfix is **PR #1719** on `fix/provider-key-env-fallback-leak` (task
`TASK_2026_2429_6205`), CI running on head `901698c9c2` at the time of writing. It lands
**before** this work. **Treat the post-hotfix tree as the baseline of every batch below.**

> [!WARNING]
> **Revision 2 baseline correction (R-K) — #1719 is OPEN and UNMERGED.** `gh pr view 1719` at
> revision time: `state: OPEN`, `mergedAt: null`, head `901698c9c2` (matches D-010), commits
> `c2b0b8b1e7` + `901698c9c2`, base `main`.
>
> **corrected:** the paragraph above and B0 both read as though the merge had already happened.
> It is still the *intent*, not a fact. Consequences the implementer must act on:
> - **B0 is a real blocking precondition, not a formality.** PR-1 cannot open until #1719 merges,
>   **or** it must be branched off `fix/provider-key-env-fallback-leak` and rebased after.
> - **Every batch's baseline below is a *branch*, not `main`.** Any batch that reads `main` as its
>   baseline will see the pre-hotfix source and will re-add work #1719 already did.
> - The four substantive D-010 claims were nevertheless **re-verified from `gh pr diff 1719`**, so
>   the table below describes the branch content accurately: the fallback narrowed to
>   `envSnapshot?.[authEnvVar]` only; both `configureProviderApiKey` global write pairs removed;
>   `ambientAuthEnv` + `captureAmbientAuthEnv()` added (`??=`, returns a copy, called from
>   `doConfigureAuthentication` **and** the top of `clearAllAuthEnvVars()`);
>   `local-native.strategy.ts:211-212` removed.

Facts confirmed by reading `gh pr diff 1719`, not assumed:

| The hotfix changes | What it does | Our branches must |
| --- | --- | --- |
| `api-key.strategy.ts:594-597` | narrows the env fallback to **`envSnapshot?.[authEnvVar]` only**, dropping the `?? ANTHROPIC_AUTH_TOKEN ?? ANTHROPIC_API_KEY` clauses — research §3.3. Branch analysis in the hotfix's `context.md` shows clause 2 was dead and clause 3 was the leak. The `envSnapshot?.[authEnvVar]` term **stays**: it is the documented openclaw/headless capability (`auth-strategy.types.ts:60-66`) | **never edit this region as their own work**; **keep the registry-var flow working** |
| `api-key.strategy.ts:607-608` and `:652-653` | removes **both** global write pairs in `configureProviderApiKey` | **not re-add, not duplicate** |
| `auth-manager.ts` — **new** | adds `ambientAuthEnv: AmbientAuthEnv \| null` and `captureAmbientAuthEnv()`, filled with `??=` on first use and returning a **copy** so a strategy mutating its `envSnapshot` cannot corrupt the capture. Called from `doConfigureAuthentication` **and at the top of `clearAllAuthEnvVars()`** (because `clearAuthentication()` can run before any configure). Needed because removing the global write would otherwise make the *second* configure of an env-fallback provider see an empty snapshot and fail | **build on it — see the O-1 reframing below.** Our B14 (retire the singleton) now rebases onto this; our `envSnapshot` parity row changes meaning |
| `local-native.strategy.ts:211-212` | removes the **real ollama.com API key** global write. Found independently by the hotfix's own code-logic review | **ours no longer.** `OWNED BY HOTFIX (#1719)` |

**Still ours in `local-native.strategy.ts` / `local-proxy.strategy.ts`**: the *placeholder* writes
at `local-native.strategy.ts:143-144` (`OLLAMA_AUTH_TOKEN_PLACEHOLDER`) and
`local-proxy.strategy.ts:91-92` (`LOCAL_PROXY_TOKEN_PLACEHOLDER`). These are routing-hint leaks,
not credentials, and stay with batch **B6**.

> [!IMPORTANT]
> **O-1 is now substantially pre-decided by the hotfix, for the three credential variables.**
> `captureAmbientAuthEnv()` *is* option (a) "seed once at startup, then own it", implemented.
> O-1 is therefore no longer "pick a policy from scratch"; it is restated below as three
> narrower choices, plus one genuinely new question the hotfix surfaced in its own
> "Residual risk" note: **a shell `ANTHROPIC_AUTH_TOKEN` (e.g. a corporate gateway token) can
> still be adopted by any third-party provider keyed to that variable.** That is the
> generic-variable attribution problem, and it is the sharpest remaining user decision.

**What remains to be done in `api-key.strategy.ts` after the hotfix** — this is our work, stated
precisely so no batch guesses:

1. `configureProxyProvider` still writes globals at **`:431-433`**
   (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `delete ANTHROPIC_API_KEY`). The hotfix does
   **not** touch this method. It is issue #1715's *primary* named site and it is **ours**
   (batch **B6**).
2. `configureProviderApiKey` (`:551-673`) and `configureDirectApiKey` (`:465-540`) still **mutate a
   shared `authEnv` parameter in place** (`:496`, `:520`, `:605-606`, `:650-651`) rather than
   returning a value. Converting them to return a `ResolvedProviderEnv` is ours (batch **B5**/**B6**)
   and it touches the lines *adjacent to* the hotfix's edits — see the rebase risk in
   `## Risks and rollback`.
3. The guard at `:577-591` becomes the general rule once the hotfix removes the exception. Ours
   only as a comment/doc update (batch **B6**).

**Open decision O-4 is settled by the user: yes, the credential-disclosure fix ships separately
and first.** **O-2 is partly settled**: the user has accepted removing the cross-provider ambient
fallback. The *remaining* O-2 surface is our own five `remove-proposed` rows, which still go to the
user. **O-1 remains open and is presented below without being decided.**

---

## Problem statement

Provider auth and routing live in **two process-wide mutable carriers**, and most children inherit
them wholesale. The three confirmed defects this plan exists to fix:

**Defect 1 — the global `process.env` carries real credentials to every child.**
Three strategies and one RPC handler write provider auth/routing into the host `process.env`:
`api-key.strategy.ts:431-433` (ours; `:607-608`/`:652-653` are the hotfix's),
`local-native.strategy.ts:143-144` and **`:211-212` where `:212` is a real ollama.com API key**,
`local-proxy.strategy.ts:91-92`, `llm-rpc-app.handlers.ts:423`, plus the 12 tier keys from
`provider-models.service.ts:858,942,946,949,1159,1366,1369,1385`. Meanwhile
`api-key.strategy.ts:491-495` in the *same file* refuses to do this for direct Anthropic, quoting
issue #1582: "a global `process.env` write here would leak this key to every child process the host
spawns, including unrelated CLI lanes (agy, Grok)". The stated hazard applies identically to the
sites that still do it.

**Defect 2 — 36 of ~40 spawn paths copy the host env wholesale, and the strip hook is unused.**
`lane-acp-spawn.ts:20-22` returns `{ ...process.env, ...CLI_CLEAN_ENV }` for every ACP lane
(antigravity, copilot, grok, kimi) and `cli-adapter.utils.ts:328` is
`{ ...process.env, ...CLI_CLEAN_ENV, ...options.env }` for every `spawnCli` lane (opencode, pi,
generic). `CLI_CLEAN_ENV` (`:373-377`) sets three colour keys and **deletes nothing** — it sits
exactly where a reader looks for the sanitiser. `AcpSpawnEnv.remove` exists for this purpose
(`acp-spawn-env.ts:13-14` declared, `:36-41` implemented) and **no profile uses it**. The ACP
contract document states the consequence instead of preventing it:
"host variables (secrets included) reach the agent as they reach a lane"
(`provider-session-open-request.ts:44-48`).

**Defect 3 — moving a value out of `process.env` and into `AuthEnv` does not scope it; it renames
the global.** `AuthManager.getAuthEnv()` returns the singleton **by reference**
(`auth-manager.ts:131-134`), strategies mutate that same object in place (`:308-313` passes
`authEnv: this.authEnv`), `configuredAuth` is a single slot (`:87`), `activeStrategy` likewise
(`:80`), and every configuration is serialized through one in-flight chain (`:187-188`, `:204-214`)
that tears the previous strategy down (`:273-284`). **Two sessions on different providers cannot
both be correct, by construction.** `AuthEnv`'s own header states the intent that is only half-kept
(`auth-env.types.ts:2-5`): "Instead of mutating process.env, auth configuration produces this
object."

Two further properties make this a redesign rather than three deletions:

- **The strip that does work is carried by a representation routine operations destroy.**
  `buildLaneEnv` (`provider-auth-resolver.ts:516-522`) blanks every key by assigning
  `undefined` rather than deleting, and its own contract doc (`:491-514`) names four operations
  that silently un-strip it: a JSON round-trip, an `Object.entries(...).filter(([,v]) => v)`, a Zod
  `.parse()` with a `Record<string, string>` shape, or a `structuredClone` through an IPC boundary.
- **Five env-scoping mechanisms disagree** (research E.1): four allowlists with four different
  platform baselines (`claude-certified-launch.ts:14-62` 47 names; `build-safe-env.ts:50-81` 32;
  `codex-app-server-process.ts:267-271` 12; the MCP SDK's own list at `stdio-server-host.ts:170`),
  two spread-then-strip designs with different key coverage (`CHAT_AUTH_KEYS` 15,
  `PROVIDER_IDENTITY_ENV_KEYS` 3), and one "clean env" that cleans no credential.

### Two research claims I corrected against source

Both change the design, so they are stated here rather than buried.

1. **`AuthEnv` has 15 keys, not 18** (`auth-env.types.ts:6-37`: 3 credential + 3 `_MODEL` + 3
   `_NAME` + 3 `_DESCRIPTION` + 3 `_SUPPORTED_CAPABILITIES`). The research's "18" and its "15
   tier/metadata keys" are mutually inconsistent. Correct counts: `AUTH_ENV_VARS` = 3,
   `PROVIDER_IDENTITY_ENV_KEYS` = 3, `ALL_TIER_ENV_KEYS` = 12, `CHAT_AUTH_KEYS` = 15 = **all** of
   `AuthEnv`.
2. **There is no current cleanup gap**, which resolves `research-orchestrator-notes.md` N-3's open
   question. `AUTH_ENV_VARS` (3) ∪ `ALL_TIER_ENV_KEYS` (12) = all 15 `AuthEnv` keys, and
   `ALL_TIER_ENV_KEYS` is itself *derived* at `sdk-model-service.ts:174-181` from
   `TIER_ENV_VAR_MAP` (`:132-136`) and `TIER_METADATA_ENV_VAR_MAP` (`:148-171`), so a fourth tier
   or a fourth per-tier var is covered automatically. The defect is structural — two unlinked lists
   whose union *happens* to be complete, with `auth-manager.ts:64` falsely labelling its 3-key list
   the "single source of truth" — **not a live leak**. This downgrades the urgency of §3.7's first
   bullet and it means the key-set work (B1) is a correctness-preserving refactor, not a bug fix.

---

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| A supplied `options.env` becomes the SDK child's **complete** env, with no `process.env` merge: `let Pt = M ? {...M} : {...process.env}` | `@anthropic-ai/claude-agent-sdk@0.3.329` `sdk.mjs:171`, and the destructuring default at `:164` | **Allowlist composition works wherever it is applied.** There is no merge to defeat it. This is what makes `allowlist(base) + resolved` a complete answer rather than a best effort. |
| `getAuthEnv()` returns the singleton by reference; strategies mutate it in place | `auth-manager.ts:131-134`, `:308-313` | The port must return an **immutable** value, or step 1 only renames the global. |
| Single `configuredAuth` slot, single `activeStrategy`, serialized configures, teardown of the previous strategy | `auth-manager.ts:87`, `:80`, `:187-188`, `:204-214`, `:273-284` | "Which provider is the process on" must become "which provider is **this scope** on". |
| ~~`ProviderAuthResolver` is **669 lines with zero `process.env` references**~~ **corrected (R-G / SC-4): the "zero references" claim is FALSE.** `provider-auth-resolver.ts:517` is a real read — `const base: Record<string, string \| undefined> = { ...process.env };` inside `buildLaneEnv`. Re-verified in revision 2: the file has **6** `process.env` hits — five in doc comments (`:374`, `:487`, `:497`, `:498`, `:501`) and **one live read at `:517`**. What survives of the claim: the resolver performs **no `process.env` write**, and it already builds a complete per-lane env. | `provider-auth-resolver.ts:517` (the read), `buildLaneEnv` `:516-522`, contract doc `:491-514` | The redesign still **generalises an existing, documented, tested pattern** — but the pattern is not yet global-free on the read side. `:517` is the spread the strip model replaces, so it is in **B5's write contract** and B5's acceptance is "no `process.env` **reference** at all", not "no write" (the old criterion passed precisely because `:517` is a read). |
| `ALL_TIER_ENV_KEYS` is computed from the two tier maps, not hand-listed, explicitly because a hand-list fell nine keys behind | `sdk-model-service.ts:174-181`; rationale `provider-auth-resolver.ts:50-66` | The repository already holds the "derive, never list" precedent the key-set work must follow. |
| The present-`undefined` strip is load-bearing and four routine operations destroy it | `provider-auth-resolver.ts:491-514` | Prefer **allowlist** over spread-then-strip: a positive `Record<string, string>` is `structuredClone`-safe, Zod-parseable and JSON-safe. The fragility disappears rather than being documented harder. |
| The certified named-Claude env is allowlist + digest + launch-time re-check, and is the only closed-by-default carrier | `claude-certified-launch.ts:14-62`, `:332-339`, `:407-417`, `:426-446`; research F-12 | **The pattern to copy. Not the code to modify** — the digest at `:407-417` means changing its key list trips `route-changed` at `:437-442`. |
| `buildSafeEnv` is an allowlist of 32 platform names with **no** provider key on it | `build-safe-env.ts:46-87`, list `:50-81` | A second, independent proof that an allowlist base is viable for a real lane today. |
| The Codex app-server allowlist is 12 anchored names + `CODEX_HOME`, upper-cased on win32, and auth travels over JSON-RPC instead of env | `codex-app-server-process.ts:255-274`, filter `:267-271`; `codex-provider.types.ts:37-41` | A third proof, and the target policy for the usage probe at `codex-account-usage.service.ts:659`. |
| `llm:setApiKey` awaits `persistToAuthSecrets`, which writes exactly the carriers the strategies read | `llm-rpc-app.handlers.ts:426`, `:457-470`; readers `api-key.strategy.ts:471`, `:575` | The global write at `:423` is **redundant for auth on all three of its providers** — removing it is behaviour-preserving, and it *fixes* the opencode/pi false sign-in. Contradicts research F-2/N-11. |
| The only production readers of `OPENROUTER_API_KEY` / `Z_AI_API_KEY` are two sign-in detection lists | `opencode-cli.adapter.ts:124`, `pi-cli.adapter.ts:130` (verified: 4 matches in 3 files workspace-wide, non-spec) | Confirms the above, and names the exact user-visible symptom the removal cures. |
| `agent-sdk` gets **ports only**; the `OAuthProxyStrategy` socket leaks because `IAuthEnvProvider` exposes no teardown and "must not grow one for this lib's benefit" | `sdk-agent-adapter.ts:576-588`; port `agent-sdk/src/lib/auth-env.port.ts:28-49` | Hexagonal constraint. A new resolver capability is a **port method declared in `agent-sdk`, implemented in `auth-providers`** — never a concrete import. |
| `secureMcpServersDelivery` does `options.env ?? process.env` then reassigns `options.env` | `mcp-servers-delivery.ts:155`, `:187`; `envLocked` throw `:151-153`; `envLocked:false` at `sdk-query-runner.service.ts:576`, `:818` | A caller that arrives without `options.env` **acquires a full host-env copy as a side effect**. The parameter must become required. |
| `AcpSpawnEnv.remove` / `mode:'replace'` are declared and correctly implemented; zero profiles use either | `acp-spawn-env.ts:13-14`, `:28`, `:36-41` | **corrected (R-A):** the old reason — "with an allowlist base there is nothing left to remove" — does **not** survive the strip model, because an ACP lane child now keeps the user's whole non-provider env (A11). The decision is unchanged but the reason is: `providerEnvStripSet()` already removes **every** provider name from **every** lane base unconditionally, so a per-profile `remove` list could only ever restate a guarantee that already holds globally — and a *weaker*, per-profile one. **Keep the hook, add no profile use** — see the divergence note. |
| `@ptah-extension/cli-engine` and `@ptah-extension/platform-cli` contain **zero** references to `AuthEnv`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_BASE_URL` | file-scoped grep over both libraries, non-spec | The benchmark libraries CLAUDE.md protects are **not** in the type change's blast radius. They only need to keep compiling. |
| `NATIVE_CLAUDE_AUTH_ENV` sets 6 keys explicitly `undefined` *because* the proxy strategies write `process.env.ANTHROPIC_BASE_URL` | **corrected (R-L):** doc comment `sdk-model-service.ts:101-109`, const `:110-117` (the old cite `:105-117` was off by 4-9 lines). The reason is stated verbatim at `:105-108`. | Once the global writes go (B6), this workaround is dead weight. Harmless, so it is cleaned in B11, not earlier. **Under the strip model (R-A) it is doubly dead**: the strip set removes `ANTHROPIC_BASE_URL` from the base, so there is no ambient value for a present-`undefined` key to blank. |
| A sibling defect of this exact class already shipped and was closed with a point guard | `provider-models-cross-provider-contamination.spec.ts:1-31` (TASK_2026_265); guard now at `provider-models.service.ts:855` | Precedent that point-guarding shared mutable state does not hold. Argues for removing the shared state. |

---

## Target architecture

Four pieces, three of which already exist in some form.

1. **`AUTH_ENV_KEYS` — one runtime key set, inseparable from the `AuthEnv` type**
   (`@ptah-extension/shared`). Replaces `AUTH_ENV_VARS` (3, `auth-manager.ts:65-69`),
   `PROVIDER_IDENTITY_ENV_KEYS` (3, `sdk-query-runner.service.ts:140-144`) and `CHAT_AUTH_KEYS`
   (15, `provider-auth-resolver.ts:68-73`). See `## Key set and sanitization` for how drift becomes
   a compile error.

2. **`ResolvedProviderEnv` — the immutable resolved-env value object** (`@ptah-extension/shared`).
   A **frozen plain object**, not a class instance, because it crosses both the DI port boundary and
   the off-thread worker message boundary (`off-thread-process-spawner-source.ts:313` passes
   `env: message.env`), where a prototype would be lost:

   ```ts
   export interface ResolvedProviderEnv {
     /** The complete positive env contribution. No present-`undefined` keys. */
     readonly vars: Readonly<Record<string, string>>;
     readonly providerId: string;
     readonly authMethod: string;
     readonly scope: AuthScope;
     readonly resolvedAt: number;
   }
   ```

   `vars` is `Record<string, string>` **with no `undefined` values** — that is the single most
   important property in this plan. It is what retires the fragile present-`undefined` contract
   `provider-auth-resolver.ts:491-514` documents, and it is only possible because the base env
   becomes an allowlist (nothing to blank).

3. **`ProviderEnvResolver` — the one producer** (`@ptah-extension/auth-providers`), evolved from
   `ProviderAuthResolver`, which is already global-free. Signature, conceptually:
   `resolve(scope: AuthScope): Promise<ResolvedProviderEnv>`. Pure with respect to the process env:
   its inputs are the stored provider profile, the scope, and the ambient seed (O-1). Because it is
   pure given those inputs, two scopes on two providers are **independently correct** — which is
   the fix for failure scenario 2.

   ```ts
   type AuthScope =
     | { kind: 'chat-session'; sessionId: string }
     | { kind: 'lane'; laneId: string }
     | { kind: 'background'; purpose: string; workspacePath?: string }
     | { kind: 'workspace'; path: string };
   ```

4. **`composeChildEnv(base, resolved)` — the one composition function**
   (`@ptah-extension/agent-sdk`, beside `build-safe-env.ts`), plus **two** base builders —
   **`hostEnvAllowlist()`** and **`providerEnvStripSet()`** — selected per path by the policy in
   `## Two env models` below. Every spawn path becomes `composeChildEnv(<base>, resolved)`.
   `buildTierEnvDefaults` is spread **here and nowhere else**, retiring the four duplicate call
   sites (`build-safe-env.ts:82`, `sdk-query-options-builder.ts:2015`,
   `sdk-query-runner.service.ts:785`, `sdk-model-service.ts` itself — research E.5).

   > **corrected in revision 2 (R-A / BD-1).** Revision 1 said "every spawn path becomes
   > `composeChildEnv(hostEnvAllowlist(), resolved)`". That single-model move is withdrawn for the
   > ambient paths. The reasoning that produced it is kept below because it is still correct *for
   > the paths that already have an allowlist*; it was wrong to extend it to the paths that do not.

   **The certified named-Claude list is deliberately NOT folded in.** Its 47 names are digest-pinned
   (`claude-certified-launch.ts:407-417`) with a launch-time re-check that throws `route-changed`
   (`:437-442`). Unifying it would trip that check for every existing named route. It stays as-is
   and `hostEnvAllowlist()` starts life as exactly `buildSafeEnv`'s current 32 names so B2 is
   behaviour-preserving.

---

## Two env models

**This section is the single biggest change in revision 2 (R-A, resolving BD-1 and BD-2).**

### Why one model was the wrong answer

Revision 1's central move was: replace `{ ...process.env }` with a ~42-name platform allowlist,
*everywhere*. The allowlist was sized **only against platform keys**, so the plan never asked what
a user's own ambient environment is *for*. The review's BD-1 showed what that costs on the
ambient paths, and the reasoning is worth preserving verbatim because it is the load-bearing
insight:

> The certified list deliberately omits `GH_TOKEN`, `SSH_AUTH_SOCK`, `CLAUDE_CONFIG_DIR`, the
> Bedrock/Vertex variables and the rest, **because a *named* route must not carry them**. That is
> the exact opposite of what the ambient route needs. Using the certified list as the model for
> the ambient path is the flaw.

Three consumers depend on the ambient env today and none of them is a named route: the Claude
chat / one-shot child and everything it spawns (A1/A3 — the CLI's own Bash tool, user stdio MCP
servers and `${VAR}` expansion, `git`/`gh`/`aws`/`npm` credentials), the opencode and pi lanes
(A10/A17/A18), and the other provider CLI lanes (A11-A16).

The task's original direction was never an allowlist. It was:

> **child env = (base env with all provider auth/routing vars *stripped*) + (resolved env)**

Revision 2 returns to it, for the ambient paths only.

### The policy

| Model | Applies to | Base is | Rationale |
| --- | --- | --- | --- |
| **STRIP (denylist)** | **Ambient / inherited paths**: the chat child (`sdk-query-options-builder.ts:2013-2032`, spread at `:2014` — migration row **A1**), the one-shot child (`sdk-query-runner.service.ts:783-798`, spread at `:784` — row **A3**), and the two lane bases (`lane-acp-spawn.ts:20-22`, `cli-adapter.utils.ts:328` — rows **A10/A11** and B9) | the **host env minus `providerEnvStripSet()`** | These paths exist to inherit the user's environment. Stripping the provider names closes the leak *and nothing else*. |
| **ALLOWLIST** | **Only where an allowlist exists today**: the certified named-route launch (`claude-certified-launch.ts:14-62`, untouched and digest-pinned at `:407-417`), the Codex app-server (`codex-app-server-process.ts:255-274`, filter `:267-271`), the `buildSafeEnv` lanes (`build-safe-env.ts:46-87`, list `:50-81` — rows A6/A8), and the usage probes (`antigravity-cli-usage.source.ts:97-112`, `kimi-cli-usage.source.ts:77-92`, `codex-account-usage.service.ts:659` — row A28/B10) | `hostEnvAllowlist()` | Already closed by construction. **The allowlist is not widened to any path that lacks one.** |

### The composition, as decided by the user at Gate 2 (D-016) — **AUTHORITATIVE**

> [!IMPORTANT]
> The user refused removals **#5 (O-5)** and **#6 (O-7)** while keeping the core fix. A purely
> **name-based** strip cannot satisfy both: deleting `ANTHROPIC_BASE_URL` by name removes the
> user's own corporate-gateway export along with a stale Ptah-written one. So the strip becomes
> **provenance-based**. What gets removed is *what Ptah put there for another provider or scope* —
> not *every occurrence of a provider name*.

For every **ambient** path (A1, A3, A4, A10, A11 and the lanes), the child env is composed in
exactly three ordered steps:

```
base    = delete(hostEnv, providerEnvStripSet())     // 1. remove EVERY provider name
ambient = pick(ambientSeed, providerEnvStripSet())   // 2. restore only the USER's own values
child   = { ...base, ...ambient, ...resolve(scope).vars }   // 3. Ptah's value for THIS scope wins
```

**Precedence: `resolve(scope)` > user ambient seed > nothing.** The user's non-provider env is
untouched by all three steps.

Why each step is there, and why none can be dropped:

| Step | Guarantees | If omitted |
| --- | --- | --- |
| 1. delete by name from the **live host env** | Nothing Ptah wrote, and nothing stale from an earlier configuration, survives into any child. This is the core fix and the whole of failure scenario 3. | A stale `ANTHROPIC_BASE_URL` keeps routing traffic — the original bug. |
| 2. restore from the **captured ambient seed** | The user's own exports survive (**O-5**, **O-7** honoured). | The user's corporate gateway and their opencode/pi keys silently stop working — the two removals they refused. |
| 3. apply `resolve(scope)` last | A Ptah-resolved value for the scope's **own** provider overrides the user's ambient one. | Selecting a provider in the UI would not take effect when the user also has an ambient export. |

> [!WARNING]
> **Step 2 must read the captured `AmbientEnvSeed`, never live `process.env`.** The seed is the
> *only* thing that distinguishes "the user exported this" from "Ptah wrote this". Reading live
> `process.env` at step 2 would re-admit exactly what step 1 removed and silently reinstate the
> bug. This is the single most defect-prone line in the design.
>
> This is sound **only because** no batch writes a provider global, so whatever the seed captured
> before the first wipe is purely shell-provided (#1719's own stated constraint,
> `auth-manager.ts` `captureAmbientAuthEnv` doc). **Any batch that reintroduces a global write,
> even temporarily, breaks the provenance reasoning** — not just the leak. Re-verify against the
> merged `AuthManager` after #1719 lands (R5, D-020), including the new remove-key
> **invalidation** path: a re-capture must not be able to pick up a Ptah-written value.

**The seed must span the same key space as the strip set (D-017).** R1 asks for a registry-derived
strip set, which therefore contains third-party names (`OPENAI_API_KEY`, `GROQ_API_KEY`,
`MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`,
`GOOGLE_GENERATIVE_AI_API_KEY`, `OPENROUTER_API_KEY`, `Z_AI_API_KEY`, ...). Step 2 restores a name
only if the **seed** carries it. A registry-derived strip set with a 15-key seed would delete every
third-party ambient key — precisely the capability the user refused to remove in **#5**. So
`AmbientEnvSeed` captures **every name in `providerEnvStripSet()`**, not 15. This extends O-1b in
the direction the user approved; it is applied and reported, not re-asked.

**A design consequence to state openly, not bury.** Under step 2 + step 3, a user with an ambient
`ANTHROPIC_BASE_URL` who selects Claude OAuth gets their OAuth traffic routed through that ambient
gateway, because the OAuth resolution deliberately does **not** emit a canonical
`ANTHROPIC_BASE_URL` that would override it. Emitting one would defeat **O-7**, which the user just
chose to keep. This is therefore **intended behaviour, not a residual leak** — the ambient value is
the user's own and Ptah never put it there. The **visible diagnostic** below is what keeps it from
being invisible. Recorded in `## Risks and rollback` as an accepted risk.

**Diagnostic (authorised by the user, non-removing).** When an ambient `ANTHROPIC_BASE_URL` reaches
a lane or chat child via step 2, emit a visible, redacted diagnostic naming the variable, the scope
and that its origin is the user's shell. It **never** removes or rewrites the value. Owned by
**B15** together with R4's redaction work.

### What the strip model preserves — the BD-1 losses that disappear

Because the base is the host env minus an explicit provider set, the user's own **non-provider**
environment **keeps flowing** to every ambient child. Named explicitly so no implementer
"tidies" them into a strip set later:

`GH_TOKEN`, `GITHUB_TOKEN`, `SSH_AUTH_SOCK`, `AWS_*`, `GIT_*`, `NPM_TOKEN`, `CLAUDE_CONFIG_DIR`,
the `CLAUDE_CODE_*` tuning keys, `ENABLE_TOOL_SEARCH`, `MAX_THINKING_TOKENS`,
`CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` (read from the host env at
`sdk-query-options-builder.ts:2022` and `build-safe-env.ts:85`), `USERNAME` / `USER` / `LOGNAME` /
`COMPUTERNAME`, and the Bedrock/Vertex set `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`,
`ANTHROPIC_VERTEX_*`, `CLOUD_ML_REGION`.

**Consequence: BD-1 needs no user approval.** Every capability the review listed under BD-1 is
`keep` under this model, and each now carries a `parity-inventory.md` row saying so (§I rows 1-3,
8, 10).

### The two B2 artifacts and their invariants

B2 produces **two** exports, with two different and non-overlapping invariants:

1. **`hostEnvAllowlist(): Record<string, string>`** — the platform base for the allowlist
   consumers. **Invariant: nothing provider-ish may ever appear on it** — across *three*
   categories, not two (SR-2): provider **auth** names, provider **identity** names, **and
   provider config-location names** (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`,
   `KIMI_CODE_HOME`, any antigravity equivalent). Config-location names are neither credentials
   nor identity, which is exactly why revision 1's two-category invariant left them unassigned.
   A consumer that needs one adds it back **explicitly**, following the existing correct pattern at
   `codex-app-server-process.ts:273` (`CODEX_HOME: this.profile.normalizedHome` appended after the
   filter).
2. **`providerEnvStripSet(): ReadonlySet<string>`** — the denylist for the ambient consumers.
   **Invariant: it contains exactly the provider auth / routing / identity names and *no* platform
   name.** Concretely it is the 15 `AUTH_ENV_KEYS` (B1) plus the provider-identity names that
   `PROVIDER_IDENTITY_ENV_KEYS` (`sdk-query-runner.service.ts:140-144`) and `CHAT_AUTH_KEYS`
   (`provider-auth-resolver.ts:68-73`) cover today. It **must not** contain a config-location name
   either: stripping `CLAUDE_CONFIG_DIR` from the ambient Claude child would silently relocate an
   ambient-OAuth user's config to `~/.claude` (BD-1's first bullet).
   A test asserts `providerEnvStripSet() ∩ hostEnvAllowlist-names = ∅`, so the two can never
   drift into contradiction.

### Residual exposure this model accepts, deliberately

The strip set holds only Ptah-owned provider auth/routing/identity names. A user's **own**
third-party keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, …) therefore still reach
**every** ambient lane child, not just the lane that owns them — e.g. an exported `GEMINI_API_KEY`
reaches copilot, grok and kimi, not only antigravity. That is **today's behaviour, unchanged**, so
it is not a regression; but it means the lane env is *not* "closed" after B9, only *de-leaked* of
Ptah's own writes. Narrowing it further is a per-lane allowlist decision and is **out of scope**
here — recorded so the next reader does not mistake B9 for full lane isolation.

### Windows case handling (R-I / SC-6) — the one place that cannot fail

Both artifacts **match case-insensitively and emit the ORIGINAL key casing.** This is not a
detail; getting it wrong drops `Path` and is the first and fatal failure on Windows Electron.

The evidence that the casing is genuinely inconsistent across the tree today:

- `buildSafeEnv` reads **by name** through the case-insensitive Windows `process.env` accessor
  (`build-safe-env.ts:50-81`, e.g. `PATH: process.env['PATH']`), so it gets the value regardless
  of the host's real casing and emits its own upper-case name.
- `{ ...process.env }` on Windows yields the **real** casing (`Path`), because a spread enumerates
  actual keys. That is what rows A1/A3/A10/A11 do today.
- The Codex filter **upper-cases** keys on win32 before testing the anchored regex
  (`codex-app-server-process.ts:258-272`, fold at `:263`, regex at `:268`) and therefore emits
  **upper-cased** names, not original ones.
- `buildAcpSpawnEnv` folds case for its `set` and `remove` matching
  (`libs/backend/acp-runtime/src/lib/acp-spawn-env.ts:25-26`, used `:31-34` and `:38-41`;
  documented at `:13-14` "matched case-insensitively on Windows").
  **corrected:** the coordinator's probe at `cli-adapters/provider-session/acp-spawn-env.ts`
  returned NOT FOUND; the file's real and only location is
  `libs/backend/acp-runtime/src/lib/acp-spawn-env.ts` (43 lines).

So an implementation that filters `Object.entries(process.env)` against an upper-case set **without
folding** drops `Path`. B2 carries a mixed-case acceptance test for exactly this.

---

### Diagram

```
                     ┌──────────────────────────────────────────┐
  stored profile ───▶│  ProviderEnvResolver  (auth-providers)   │
  secret storage ───▶│  • pure given (profile, scope, seed)     │
  ambient seed ─────▶│  • zero process.env access               │──┐
  (policy O-1)       │  • one cache entry per AuthScope         │  │
                     └──────────────────────────────────────────┘  │
                                        ▲                          │
       declared in agent-sdk,           │ IProviderEnvResolver     │  ResolvedProviderEnv
       implemented in auth-providers ───┘ (PORT — hexagonal)       │  { vars: Record<string,string>
                                                                   │    providerId, authMethod,
                                                                   │    scope, resolvedAt }  FROZEN
                                                                   ▼
  TWO BASE MODELS (revision 2, R-A) — see ## Two env models
  ─────────────────────────────────────────────────────────
  process.env ─┬▶ STRIP: host env MINUS ──▶ ┌──────────────────────────────────┐
               │   providerEnvStripSet()    │ composeChildEnv(base, resolved)  │
               │   (ambient paths: the      │ = { ...base, ...resolved.vars }  │
               │    user's own env keeps    │ + buildTierEnvDefaults (ONE site)│
               │    flowing)                └──────────────────────────────────┘
               │                                            │
               └▶ ALLOWLIST: hostEnvAllowlist()             │
                   (ONLY where one exists today)            │
                                                            │
                        ┌───────────────┬───────────────┬────┴──────────┬────────────────┐
                        ▼               ▼               ▼               ▼                ▼
                  chat child       one-shot /        ACP lanes      spawnCli lanes   Codex usage
                  (A1) STRIP       background       (A11–A16)       (A10,A17,A18)    probe (A28)
                                   (A3,A30–A35)      STRIP           STRIP           ALLOWLIST
                                   STRIP                                             (+proxy/cert)

  UNCHANGED, already closed by default (ALLOWLIST model, not widened):
    certified named-Claude (A2,A5,A7,A29) — allowlist + digest   claude-certified-launch.ts:14-62
    buildSafeEnv lanes     (A6,A8)        — becomes a caller of hostEnvAllowlist()
    Codex app-server       (A20)          — 12-name anchored filter, auth over JSON-RPC
    MCP stdio gateway      (A21)          — MCP SDK allowlist, applied twice

  Both bases match case-INSENSITIVELY and emit ORIGINAL casing (R-I: `Path` must survive).

  NOTHING writes process.env for provider auth/routing.  ◀── the invariant
```

### Ports and DI changes

- **`agent-sdk/src/lib/auth-env.port.ts`** gains `IProviderEnvResolver` beside the existing
  `IAuthEnvProvider` (`:28-49`). `IAuthEnvProvider.getAuthEnv(): AuthEnv` (`:29`) is **replaced**
  by `IProviderEnvResolver.resolve(scope)`. Per the repository rule at `sdk-agent-adapter.ts:587`
  ("hexagonal — `agent-sdk` gets ports only") the interface is declared here and implemented in
  `auth-providers`; `agent-sdk` never imports the concrete resolver.
- **`auth-providers/src/lib/di/tokens.ts`** gains a `SDK_PROVIDER_ENV_RESOLVER` token. The existing
  `SDK_AUTH_ENV` token (`auth-providers-tokens/src/lib/tokens.ts:3`, bound at
  `auth-providers/src/lib/di/register.ts:73`) is **retired** — it is the DI registration of the
  mutable singleton and must not survive, or the singleton survives with it.
- **`auth-providers/src/lib/auth/auth-strategy.types.ts`**: `AuthConfigureContext.authEnv: AuthEnv`
  (`:59`, documented at `:58` as "The shared mutable AuthEnv singleton — strategies write their env
  vars here") is removed. `IAuthStrategy.configure` (`:99`) returns the resolved values instead of
  mutating a parameter; its doc at `:92-93` ("Set ... on authEnv / Sync to process.env (SDK
  subprocess reads these)") is rewritten — that comment is currently the *specification* of the
  defect.
- **Electron composition root**: the resolver registers in the matching phase under
  `apps/ptah-electron/src/di/`, and `apps/ptah-electron/src/di/expected-resolvable.ts` is updated so
  `container.smoke.spec.ts` keeps passing. `Assumption`: the resolver belongs in the same phase that
  currently registers `AuthManager`; the implementer must confirm by reading the phase files before
  editing — this plan did not open them.
- **Benchmark**: `libs/backend/cli-engine/src/lib/container.ts` has its own container. Verified that
  `cli-engine` and `platform-cli` reference neither `AuthEnv` nor the routing vars, so they need a
  binding only if a retained benchmark path resolves the new port. `Assumption` — confirm before
  B14.

---

## Precedence rules

One ordered rule set replaces the two that disagree today
(`sdk-query-options-builder.ts:1396-1398` for interactive, `sdk-query-runner.service.ts:710-714`
for one-shot). Highest wins; a rule that matches stops the search.

1. **A certified named-Claude route wins outright.** Preserves
   `sdk-query-options-builder.ts:1396-1398`'s existing first rule. The env is the certified object
   only; no credential key can appear. The resolver is not consulted.

   **Rule 1 vs a one-shot override (R-F / SC-3).** Today the one-shot path applies
   `authEnvOverride` ahead of the singleton (`sdk-query-runner.service.ts:710-714`), and nothing in
   source forbids a named route *plus* a one-shot override arriving together. **Resolution: rule 1
   still wins, and a one-shot override arriving on a certified named scope is a hard error, not a
   silent downgrade.** Rationale from source, not preference: the certified env is digest-pinned
   (`claude-certified-launch.ts:407-417`) and re-checked at launch, throwing `route-changed`
   (`:437-442`), and `mcp-servers-delivery.ts:151-153` already **throws** rather than widening an
   env under `envLocked: true`. Silently applying the override would produce exactly the
   `route-changed` throw later, at a worse place. B11 owns the explicit error.
2. **An explicit per-scope override**, when the caller supplied one (today's `authEnvOverride` /
   `OneShotAuthOverride`, `sdk-query-runner.service.ts:173-178`).
3. **The scope's own stored provider profile** — the workspace's `ProviderProfile`
   (`provider-profile.types.ts:20-32`) resolved through secret storage.
4. **The active provider's stored profile**, when the scope declares no provider of its own. This is
   today's `authSource: 'fallback-active'` (`background-target-resolver.ts:216`) made explicit
   instead of ambient.
5. **The ambient seed** — **participates per O-1a, now SETTLED: option (ii), explicit per-provider
   opt-in (D-013).**

   > **SETTLED AT GATE 2.** The rule is: the ambient seed participates for **direct Anthropic
   > unconditionally** (#1719's shipped capture-once), and for a **third-party provider only when
   > that provider has an explicit opt-in** recorded for it. Absent an opt-in, an ambient value may
   > **not** configure a third party — the openclaw/headless flow continues to work for any provider
   > the user opts in, which is why (ii) was chosen over (iii).
   >
   > **Do not confuse this with O-7.** Rule 5 governs whether an ambient value may **configure a
   > provider inside Ptah**. O-7 governs whether an ambient value **reaches a child process's env**,
   > and the user kept that unconditionally (D-015 #6). A provider without an opt-in therefore still
   > sees the user's ambient variable in its child env (step 2 of the composition) — it just cannot
   > be *configured from* it. These are different questions with different answers, and conflating
   > them would re-break one decision or the other.

   > **corrected in revision 2 (R-E / SC-2).** Revision 1 read: "only for direct Anthropic. Never
   > for a third-party provider (the hotfix establishes this)." That was wrong twice. It
   > contradicted this plan's own `## Baseline and sequencing`, where #1719 **keeps**
   > `envSnapshot?.[authEnvVar]` for third parties — the documented openclaw/headless capability at
   > `auth-strategy.types.ts:60-66` — and it **settled O-1a**, which is user-reserved. The rule may
   > not pre-decide it.
   >
   > **The rule, restated:** the ambient seed participates for direct Anthropic unconditionally
   > (that is #1719's shipped capture-once, O-1 option (a)). Whether it may also configure a
   > **third-party** provider is **O-1a**, and until the user decides, the resolver must be written
   > so that *both* branches are expressible by configuration, not by an edit: option (i) keep,
   > (ii) explicit per-provider opt-in, (iii) refuse. The implementer must not hard-code one.
6. ~~**Refuse.** No silent ambient ride.~~ **WITHDRAWN at Gate 2 (D-015): removal #3 was refused,
   so `workspace-llm-resolver.ts:329-339` KEEPS today's ambient degradation and B13 is
   UNSCHEDULED.**

   > The rule as drafted would have retired "the query rides the process-wide auth". The user
   > declined: background work whose own provider cannot be resolved **continues to run** on the
   > chat session's provider rather than refusing with a named reason. Rule 6 therefore reads:
   > **fall back to the active provider, as today**, and the `authSource: 'fallback-active'` marker
   > (`background-target-resolver.ts:216`) stays meaningful rather than becoming a refusal path.
   >
   > This is a deliberate, user-chosen exception to the plan's "no ambient ride" principle. It is
   > the one place the redesign does **not** make provider selection fully explicit, and the
   > residual debt (research E.6's two coexisting identity answers) is accepted — see
   > `## Risks and rollback`.

Within a resolved env: credential/routing keys come from rules 2–5; the 12 tier keys come from the
**same** provider's own mapping and from nowhere else; `buildTierEnvDefaults` fills tier gaps last,
at the single composition site.

### Where "the declared provider" comes from, per scope kind (R-F / SC-3)

Rules 3 and 4 turn on whether "the scope declares a provider of its own". Revision 1 left that
undefined for two of the four `AuthScope` kinds, which carry **no provider field**. Defined here:

| `AuthScope` kind | "Declared provider" resolves from | Rule 3 applies when | Evidence |
| --- | --- | --- | --- |
| `{ kind: 'workspace'; path }` | the workspace's stored `ProviderProfile` for `path` | a profile exists for that path | `workspace-provider-profile-resolver.ts:186-192`; `provider-profile.types.ts:20-32` |
| `{ kind: 'background'; purpose; workspacePath? }` | `workspacePath`'s profile when present, else **none** → rule 4 | `workspacePath` is set **and** has a profile | `background-target-resolver.ts:162-198`; `authSource:'fallback-active'` `:216` |
| `{ kind: 'chat-session'; sessionId }` | **no field today.** The session's workspace is the declaring entity: the scope must carry the originating `workspacePath` so rule 3 can run. **This is a required addition to `AuthScope` in B5**, not a lookup the resolver can perform — the resolver is pure and may not reach for a session registry. | the session's workspace has a profile | `AuthScope` as drafted in `## Target architecture` piece 3 has only `sessionId` |
| `{ kind: 'lane'; laneId }` | **no field today.** Same addition: the lane's provider id is already known at spawn (`ptah-cli-registry.ts:1553-1589` builds a per-provider auth env), so the scope carries `providerId` explicitly. | the lane names its provider | `ptah-cli-registry.ts:1570-1572` (the deliberate empty-env case) |

**Consequence for B5**: `AuthScope` as drafted is under-specified. `chat-session` gains
`workspacePath`, `lane` gains `providerId`. Without them rules 3 and 4 are undecidable for the two
busiest scope kinds, and the resolver would have to become impure to compensate.

### The rules 3 / 4 / 5 triple match, resolved (R-F / SC-3)

A direct-Anthropic profile with **no stored key**, an ambient seed present, and
`authMethod: 'claudeCli'` matches rules 3, 4 and 5 simultaneously under revision 1's wording.
Resolution, in order:

1. **`authMethod` is evaluated before the credential search.** `authMethod: 'claudeCli'` means the
   child authenticates through the CLI's own on-disk login, not through an env credential — the
   `cli` strategy "sets no env var" (`auth-strategy.types.ts:82`) and has no `process.env` access
   at all. So the result is `vars = {}` and **rules 3-5 do not run**. This is the common case and
   it now has a worked example below.
2. If `authMethod` is an env-credential method, rule 3 runs and **a profile that exists but has no
   stored key is a rule-3 *miss*, not a rule-3 refusal.** Search continues.
3. Rule 4 then runs only if the scope declared no provider (see the table above). A scope that
   *did* declare one does **not** fall through to the active provider — that would reintroduce
   cross-provider contamination through the back door, the exact defect
   `provider-models-cross-provider-contamination.spec.ts:1-31` guards.
4. Rule 5 is therefore reached only for a declared-provider scope whose profile has no key, and
   then only per O-1a.

### Worked examples

| Provider kind | Scope | Resolution |
| --- | --- | --- |
| **Claude OAuth / subscription (named account)** | chat session S1 | Rule 1. Env = `certifiedNamedEnv(route, launch)` — the 47-name allowlist plus `CLAUDE_CONFIG_DIR`/`CLAUDE_SECURESTORAGE_CONFIG_DIR` forced to the route dir and run-policy keys as `'1'`. No `ANTHROPIC_*` credential exists. `resolve()` is never called. |
| **Claude API key (direct)** | chat session S1 | Rule 3 → stored `apiKey` credential (`api-key.strategy.ts:471`). `vars = { ANTHROPIC_API_KEY: <key> }`. No `ANTHROPIC_BASE_URL` (direct Anthropic needs none, and `buildTierEnvDefaults` returns `{}` for it — `sdk-model-service.ts:230-232`). If no key is stored: rule 5 under O-1, else rule 6 refuse. |
| **Anthropic-compatible proxy (OpenRouter / Z.ai / Moonshot)** | chat session S1 | Rule 3 → `getProviderKey(providerId)`; strategy starts the translation proxy; `vars = { ANTHROPIC_BASE_URL: <proxyUrl>, ANTHROPIC_AUTH_TOKEN: <placeholder> }` and **`ANTHROPIC_API_KEY` is simply absent** — today it is set to `''` in `authEnv` (`api-key.strategy.ts:430`) while being `delete`d from `process.env` (`:433`), an asymmetry that only matters under a *bare* spread of `process.env`. Under **either** target model absence is unambiguous and the `''` sentinel is deleted — the allowlist never lists `ANTHROPIC_API_KEY`, and the strip set always removes it (R-A). The real key goes to `providerModels.switchActiveProvider` (`:438-440`) and nowhere near an env. |
| **Anthropic-compatible direct (no proxy)** | chat session S1 | Rule 3. `vars = { ANTHROPIC_BASE_URL: <provider host>, [authEnvVar]: <stored key> }` where `authEnvVar` is `getProviderAuthEnvVar(providerId)` (`provider-registry.ts:737`), i.e. `ANTHROPIC_AUTH_TOKEN` for every registry entry except `anthropic-api-lane-entry.ts:10` and `claude-cli-provider-entry.ts:29` (`ProviderAuthEnvVar` = `z.enum(['ANTHROPIC_AUTH_TOKEN','ANTHROPIC_API_KEY'])`, `provider-registry.ts:390`, default `:400`). **With no stored key, the outcome is O-1a and BOTH branches must be expressible** — **corrected (R-E):** revision 1 said "No ambient fallback — rule 5 excludes third parties", which settled O-1a. The two branches: **O-1a (i) / (ii)-opted-in** → rule 5, `vars = { ANTHROPIC_BASE_URL: <provider host>, [authEnvVar]: <ambient seed value> }`, i.e. #1719's preserved openclaw/headless flow (`auth-strategy.types.ts:60-66`); **O-1a (ii)-not-opted-in / (iii)** → rule 6, refuse with "No API key configured for `<provider>`". |
| **Ambient Claude CLI login — `authMethod: 'claudeCli'`, no named account** (**NEW in revision 2, R-F; the most common configuration and revision 1 had no example for it**) | chat session S1 | **Not rule 1** (no certified named route — rule 1 requires one). **Not rules 3-5** either: `authMethod` is evaluated first and `claudeCli` means the child authenticates through the CLI's own on-disk login. The `cli` strategy "sets no env var" (`auth-strategy.types.ts:82`) and contains no `process.env` access. **Result: `vars = {}`.** The child's `CLAUDE_CONFIG_DIR` reaches it **from the host env through the STRIP base** — it is *not* in `providerEnvStripSet()` and must never be (see `## Two env models`), and it is read host-side at `usage-source-registry.ts:12`. Under revision 1's allowlist model this user silently landed on `~/.claude`; that is BD-1's first bullet and the strip model is what fixes it. |
| **Rule 2 — explicit one-shot override** (**NEW in revision 2, R-F**) | background B1 (memory curator, A30) | Rule 2. The caller supplies `OneShotAuthOverride` (`sdk-query-runner.service.ts:173-178`, applied `:710-714`). `vars = override.env` verbatim; the resolver is consulted for **nothing** else, and tier gaps are still filled at the single composition site. This is the path `buildLaneEnv` feeds today (`provider-auth-resolver.ts:516-522`), which is why B5 retires `:517`'s spread rather than the override mechanism. |
| **Rule 4 — no declared provider** (**NEW in revision 2, R-F**) | background B2, `{ kind:'background', purpose:'commit-message' }` with **no** `workspacePath` | Rule 3 cannot run (nothing declared — see the scope table). Rule 4 resolves **the active provider's stored profile explicitly**, which is today's `authSource: 'fallback-active'` (`background-target-resolver.ts:216`) made deliberate instead of ambient. `vars` = that provider's own resolved env. The capability survives; only the mechanism becomes explicit. Gated by `background-model-router.ts:106-107` as today. |
| ~~**Rule 6 — refuse**~~ **WITHDRAWN at Gate 2 (D-015): rule 6 is "fall back to the active provider, as today"** | background B3, a cron job whose workspace profile cannot be resolved | Rules 1-5 all miss. ~~**Refuse with a named reason**~~ — **the user REFUSED removal #3, so this keeps riding the chat session's credentials exactly as `workspace-llm-resolver.ts:329-339` does today, and B13 is UNSCHEDULED.** `parity-inventory.md` user impact 6 therefore describes a loss that will **not** happen. The skill-synthesis stall (`lane-resolver.service.ts:21-30`) is already this rule and is unchanged. |
| **Ollama local (Anthropic-native daemon)** | chat session S1 | Rule 3. `vars = { ANTHROPIC_BASE_URL: <daemon>, ANTHROPIC_AUTH_TOKEN: OLLAMA_AUTH_TOKEN_PLACEHOLDER }`. A placeholder, not a secret. |
| **Ollama Cloud direct** | chat session S1 | Rule 3. `vars = { ANTHROPIC_BASE_URL: OLLAMA_CLOUD_DIRECT_BASE_URL, ANTHROPIC_AUTH_TOKEN: <real ollama.com key> }` — a **real credential**, scoped to S1 and present in no other env. Today it is global (`local-native.strategy.ts:212`). |
| **LM Studio (local proxy)** | chat session S1 | Rule 3. `vars = { ANTHROPIC_BASE_URL: <proxyUrl>, ANTHROPIC_AUTH_TOKEN: LOCAL_PROXY_TOKEN_PLACEHOLDER }`. |
| **Codex** | lane L1 | Rules do not apply to env: Codex auth travels over JSON-RPC `account/login/start` (`codex-provider.types.ts:37-41`). `resolve()` returns `vars = {}` and the child env is `hostEnvAllowlist()` + `CODEX_HOME`. Explicitly representable — `ptah-cli-registry.ts:1570-1572` already relies on an empty env for native-subscription providers. |
| **Antigravity** | lane L2 | `vars = { GEMINI_API_KEY: <stored key> }` via the profile's `set` block (`antigravity-acp-profile.ts:292-297`, `:316-319`). With the **strip base** (A11, R-A), the lane no longer *also* receives the chat provider's `ANTHROPIC_AUTH_TOKEN` (today it does — research C/A13), while the user's own non-provider env still reaches the lane. |
| **Copilot / Grok / Kimi** | lanes | `vars = {}`; they use their own `/login` and on-disk homes. The **strip base** is the entire fix for these three (R-A) — and it is the model that keeps their on-disk homes reachable, since `GROK_HOME` / `KIMI_CODE_HOME` are not provider-auth names and so are never stripped (see SR-2 and rows I.8–I.10). |
| **Two providers at once** | S1 = Claude OAuth, S2 = OpenRouter | Rule 1 for S1, rule 3 for S2. Two independent frozen objects, two independent cache entries. **Today impossible** (`auth-manager.ts:87`, `:80`, `:204-214`). This is the plan's headline behaviour change. |

---

## Key set and sanitization

**The single source of truth is the `AuthEnv` type, made inseparable from a runtime tuple by a
compile-time proof.** The current claim of a single source
(`auth-manager.ts:64`: "All auth-related environment variable names (single source of truth)") is
false — it lists 3 of 15.

Why not simply derive the type from a tuple (`Partial<Record<K, string>>`)? Because `AuthEnv`'s
per-field JSDoc is load-bearing documentation — `auth-env.types.ts:25-33` is the only place that
records that `_SUPPORTED_CAPABILITIES` is an **allowlist** that overrides the SDK's own detection,
and a mapped type discards it. So: **keep the interface, add the tuple, and make them provably
equal.**

```ts
// libs/shared/src/lib/types/auth-env.types.ts
export const AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_DEFAULT_SONNET_MODEL', /* ... all 15 ... */
] as const;

export type AuthEnvKey = (typeof AUTH_ENV_KEYS)[number];

// Drift is a COMPILE ERROR, in both directions. Adding a field to the interface
// without the tuple fails, and vice versa.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

// R-L: `export`ed deliberately. As a bare `const` it is an unused local and
// fails `noUnusedLocals` / the unused-vars lint rule — the assertion would
// break the build it exists to protect. A `satisfies` form is equally
// acceptable; what is not acceptable is a non-exported unused local.
export const authEnvKeysAreExhaustive: Exact<keyof AuthEnv, AuthEnvKey> = true;
```

Then:

- `AUTH_ENV_VARS` (`auth-manager.ts:65-69`) — **deleted**.
- `PROVIDER_IDENTITY_ENV_KEYS` (`sdk-query-runner.service.ts:140-144`) — **deleted** with
  `clearLeakedProviderIdentity` (`:160-171`); the **strip base** makes both unnecessary (R-A) —
  `providerEnvStripSet()` is an unconditional superset of its three conditional keys, so the
  replacement is strictly stronger (see migration row A3).
- `CHAT_AUTH_KEYS` (`provider-auth-resolver.ts:68-73`) — **deleted**; it already equals
  `AUTH_ENV_KEYS`, so this is a rename, not a coverage change.
- `ALL_TIER_ENV_KEYS` (`sdk-model-service.ts:174-181`) — **kept**. It is correctly derived and it
  answers a different question ("which keys are tier-scoped").
  ~~A compile-time `ALL_TIER_ENV_KEYS ⊆ AUTH_ENV_KEYS` assertion is added so a tier key can never
  leave the set.~~ **corrected (R-L): that assertion is dropped — it is vacuous.**
  `ALL_TIER_ENV_KEYS` is **already declared** `ReadonlyArray<keyof AuthEnv>` at
  `sdk-model-service.ts:174`, so once `Exact<keyof AuthEnv, AuthEnvKey>` holds, the subset relation
  is true by construction and the extra assertion proves nothing. Writing a test that cannot fail is
  worse than writing none: it reads as coverage.
- **A duplicate check on the tuple is added** (R-L). `AUTH_ENV_KEYS.length === 15` only *partly*
  covers it — a tuple with one name twice and one name missing has length 15 and still satisfies
  `Exact`, because `keyof` collapses duplicates in the union. The explicit assertion is
  `new Set(AUTH_ENV_KEYS).size === AUTH_ENV_KEYS.length`.

> [!IMPORTANT]
> **corrected in revision 2 (R-A / BD-1).** This subsection previously read
> "**Sanitization is by allowlist, not by strip** — the single most consequential choice here".
> That is **superseded**. Sanitization is now by **two models**, chosen per path (see
> `## Two env models` and the `Target policy` column of the migration table). The evidence below is
> kept in full, because it is still what makes each model safe where it is used — only the
> conclusion "allowlist everywhere" is withdrawn.

**Sanitization is by allowlist where an allowlist already exists, and by an explicit provider strip
set on the ambient paths.** Both produce a positive `Record<string, string>`; neither relies on
present-`undefined`. What the original evidence actually establishes:

- The SDK makes a supplied `options.env` the child's **complete** env with no `process.env` merge
  (`sdk.mjs:171`). This is **model-independent**: it means whatever we hand the child *is* the env,
  so a strip base is just as total as an allowlist base — there is nothing left to leak through
  either way. Revision 1 read this as an argument *for the allowlist*; it is not. It is an argument
  that the supplied object must be complete, which both models satisfy.
- `provider-auth-resolver.ts:491-514` documents the cost of the **present-`undefined`** strip: a
  JSON round-trip, a truthiness filter, a Zod `Record<string, string>` parse or a `structuredClone`
  across IPC each silently un-strips it "with no type error and no observable failure until a
  background run happens on the chat provider's credentials". **This remains the reason
  present-`undefined` is forbidden — and `providerEnvStripSet()` is not that mechanism.** It
  `delete`s the key and returns a positive `Record<string, string>`, so none of the four break-modes
  at `:504-514` applies. The warning is honoured, not overridden.
- Four of the ~40 spawn paths are already correct, and **all four are allowlists**
  (`claude-certified-launch.ts:14-62`, `build-safe-env.ts:50-81`,
  `codex-app-server-process.ts:267-271`, `stdio-server-host.ts:170`). Those four **keep** the
  allowlist model — this is exactly the "allowlist where one exists today" half of R-A. What
  revision 1 inferred from them was too strong: all four serve paths that deliberately carry
  *nothing* ambient, so they are no evidence about the three paths (A1/A3, opencode/pi, the ACP
  lanes) whose whole purpose is to carry the user's own environment.
- Consequence to accept deliberately: `stripUndefinedEnv` (`off-thread-process-spawner.ts:252-259`,
  applied `:964`) becomes a no-op for provider keys under **both** models. It stays — it is correct
  where it sits and serves key-set parity — but the comment at `:245-251` should stop being the
  thing a reader relies on for scoping.
- **The one invariant both models share, and the only one B2 must prove**: the allowlist and the
  strip set are **disjoint**, and every provider auth/identity/config-location name is in exactly
  one of them (the strip set) and never on the allowlist.

---

## Per-spawn-path migration table

Every path from `research-spawn-paths.md` Table A. "Who changes" names the batch.

| # | Path | Current policy | Target policy | Who changes | Risk |
| --- | --- | --- | --- | --- | --- |
| A1 | Interactive chat SDK session (ambient) | `{...process.env, ...buildTierEnvDefaults, ...effectiveAuthEnv, ...}` — `sdk-query-options-builder.ts:2013-2032`, spread `:2014` | **STRIP (R-A):** `composeChildEnv(stripProviderEnv(process.env), resolve(chat-session))` | **B11** | **Medium** (was High). **corrected (R-A / BD-1):** revision 1's target was `composeChildEnv(hostEnvAllowlist(), …)`, which would have stripped the user's whole non-provider env from the chat child and everything it spawns — the CLI's Bash tool, user stdio MCP servers and their `${VAR}` expansion, `git`/`gh`/`aws`/`npm` credentials, `CLAUDE_CONFIG_DIR`, Bedrock/Vertex, and `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` read at `:2022`. The strip model removes that whole risk class, which is why the risk drops to Medium: the only way to break this path now is to put a platform name in the strip set, and B2's disjointness test forbids that. The revision-1 mitigation (seed the allowlist as a *superset*, never an intersection) is retained for the paths that still use the allowlist model. |
| A2 | Interactive chat, named Claude account | certified object only, `envLocked:true` | **unchanged** | — | None. Digest-pinned; do not touch. |
| A3 | One-shot SDK query (all background callers funnel here) | `{...process.env, ...}` + conditional 3-key strip — `sdk-query-runner.service.ts:783-798`, spread `:784`, conditional strip `:786-788` | **STRIP (R-A):** `composeChildEnv(stripProviderEnv(process.env), resolve(scope))`; `clearLeakedProviderIdentity` deleted — **the strip model is what makes that deletion safe**, since the strip set is a superset of its three keys | **B11** | **Medium** (was High). Every background caller inherits this change at once, so the strip model matters more here than anywhere: `clearLeakedProviderIdentity` (`:160-171`) is a *conditional 3-key* blanker and `providerEnvStripSet()` is an *unconditional 15+identity-key* strip, so the replacement is strictly stronger. Same correction as A1. |
| A4 | SDK model-catalog probe (ambient) | `{...process.env, ...authEnv}` — `sdk-model-service.ts:1434` | **STRIP (R-A):** `composeChildEnv(stripProviderEnv(process.env), resolve(scope))` | **B11** | Medium. A wrong base URL here caches a wrong catalogue (research C/A4) — which the strip set fixes directly, since `ANTHROPIC_BASE_URL` is in it. |
| A5 | Model-catalog probe (named) | certified | **unchanged** | — | None. |
| A6 | Claude CLI / Ptah-CLI lane (ambient) | `buildSafeEnv` 32-name allowlist | `buildSafeEnv` becomes a caller of `hostEnvAllowlist()`; semantics identical | **B2** | Low. Behaviour-preserving if the shared list starts as this list. |
| A7 | Claude CLI lane (named) | certified | **unchanged** | — | None. |
| A8 | Ptah-CLI registry lane (API-key providers) | `buildAuthEnv` → `buildSafeEnv` | `buildAuthEnv` returns a `ResolvedProviderEnv`; empty for `nativeAuth` (`ptah-cli-registry.ts:1570-1572`) stays expressible | **B5**, **B9** | Medium. Pinned by `ptah-cli-registry-anthropic-api.spec.ts:78,116-121`. |
| A9 | Ptah-CLI spawn-options assembly | builds no child env | **unchanged** | — | None. |
| A10 | `spawnCli` shared helper (opencode, pi, generic, probes) | `{...process.env, ...CLI_CLEAN_ENV, ...options.env}` — `cli-adapter.utils.ts:328` | **STRIP (R-A):** `{...stripProviderEnv(process.env), ...CLI_NO_COLOR_ENV, ...options.env}` | **B9** | **Medium** (was High). **corrected (R-A / BD-2):** the allowlist target would have broken opencode and pi. Their sign-in detection reads the **host** `process.env` in-process (`opencode-cli.adapter.ts:690`, `pi-cli.adapter.ts:487`) over 9 and 8 provider keys (`:121-131` / `:122-131`), so an allowlist child env would have made a user with `OPENAI_API_KEY` exported see "signed in" and then fail at runtime — a worse version of the defect B7 cures. Under the strip model those user-owned keys keep flowing, so detection and child env agree. "A rival CLI that needs an undocumented host var fails at runtime" also disappears: nothing undocumented is removed. |
| A11 | ACP lane base env | `{...process.env, ...CLI_CLEAN_ENV}` — `lane-acp-spawn.ts:20-22` | **STRIP (R-A):** `{...stripProviderEnv(process.env), ...CLI_NO_COLOR_ENV}` | **B9** | **Medium** (was High). Same correction, for the four ACP vendors. **`PTAH_LANE_ENV_SPEC` is RESOLVED, not UNCONFIRMED (R-L):** it appears in exactly one place, `lane-acp-spawn.spec.ts:54` (set) / `:56` (asserted) / `:58` (deleted), set by no source file — it is purely that spec's fixture. That spec asserts host **pass-through** and so **must be rewritten by B9**; it is now in the Rewrite list. |
| A12 | ACP child env merge (`buildAcpSpawnEnv`) | `{...baseEnv}` + profile `set`; `remove` unused | **unchanged code**; it inherits A11's narrowed base | — | None. |
| A13 | antigravity (agy) | A11 base + `{GEMINI_API_KEY}` | A11 target + same `set` | **B9** | Medium. Today it also inherits `ANTHROPIC_AUTH_TOKEN`; that stops. |
| A14 | copilot | A11 base, nothing injected | A11 target | **B9** | Low. |
| A15 | grok | A11 base, nothing injected | A11 target | **B9** | Low. |
| A16 | kimi | A11 base; `HOME`/`USERPROFILE` for discovery | A11 target — **both must be on the allowlist** | **B9** | Medium. `HOME`/`USERPROFILE` are in `buildSafeEnv` already. |
| A17 | opencode | A10 base + `OPENCODE_CONFIG_CONTENT`; **reads** provider keys as sign-in (`:121-131`, `:690`) | A10 STRIP target **plus** the Ptah-stored key threaded in through `options.env` (B7, R-C) | **B7**, **B9** | Medium. **corrected (R-B / R-C):** revision 1 said "a user who relied on an ambient key signing opencode in loses that — **intended**". Under the strip model that is **no longer the outcome for 8 of the 9 keys** at `:121-131` — `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY` all keep flowing, and detection stays truthful. The **one** remaining loss is `ANTHROPIC_API_KEY` (`:122`), which is Ptah-owned and **is** in the strip set → **new user-reserved decision O-5** and a parity row. Separately, the Ptah-*stored* OpenRouter/Z.ai key must be threaded in explicitly, because deleting `llm-rpc-app.handlers.ts:423` removes its only delivery path (**BD-3 / O-6**). |
| A18 | pi | A10 base, no `env` argument; reads keys at `:122-131`, `:487` | A10 STRIP target; same explicit threading | **B7**, **B9** | Medium. Same correction. Pi's list is 8 keys with `ANTHROPIC_API_KEY` first (`:123`) and `OPENROUTER_API_KEY` at `:130`. **Note `pi-cli.adapter.ts:493` returns `true` unconditionally** after the env check, so pi's detection is already optimistic; the strip model does not make it worse, and no test should assert pi reports signed-out. |
| A19 | cursor | in-process SDK; `process.env['CURSOR_API_KEY']` read **before** the secret store (`:253-268`) | **UNCHANGED — shell-first stays** | **none (B16 UNSCHEDULED)** | None. **Removal #4 REFUSED at Gate 2 (D-015)**; the ambient-first precedence is kept by the user's choice. `CURSOR_API_KEY` is still stripped at step 1 and restored from the seed at step 2, which is what preserves it. |
| A20 | Codex app-server lane | 12-name anchored allowlist + `CODEX_HOME` | **unchanged** | — | None. Already the target shape. |
| A21 | MCP gateway stdio child | MCP SDK allowlist, applied twice | **unchanged** | — | None. `stdio-server-host.spec.ts:193,211` is the model assertion. |
| A22 | Claude SDK child spawn seam (off-thread) | faithful pass-through of `options.env` | **unchanged** | — | None. Cannot introduce or stop a leak. |
| A23 | Electron utility processes (7 factories) | implicit inherit, `utilityProcess.fork` with no `env` | **unchanged** — out of scope | — | Low once nothing writes credentials. See `## Out of scope`. |
| A24 | Review command runner | implicit inherit | **unchanged** — out of scope | — | Low, as A23. |
| A25 | Provider-session orphan-sweep PID probe | `{...process.env, LC_ALL}` / implicit | **unchanged** — out of scope | — | Low; `ps`-class child. |
| A26 | Claude CLI path resolver (`where`/`which`) | implicit inherit | **unchanged** — out of scope | — | Low. |
| A27 | CLI provider **login** command | implicit inherit | **unchanged** — out of scope | — | Medium today (a login runs with another provider's credentials in env); **drops to Low** once B6/B7 land, which is why it needs no batch. |
| A28 | Codex account-usage probe | `{...process.env, CODEX_HOME}` — `codex-account-usage.service.ts:659` | A20's allowlist **+ the proxy/cert names + `CODEX_HOME`** (R-H) | **B10** | Low. Background probe; the asymmetry with A20 is the whole justification. **corrected (R-H / SC-5):** A20's list is 12 names only (`codex-app-server-process.ts:267-271`: `PATH`, `PATHEXT`, `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `LANG`, `LC_ALL`, `HOME`, `USERPROFILE`, `TMP`, `TEMP`, `TMPDIR`) and carries **no proxy or cert name**. Adopting it verbatim would take a probe that reaches the network today and **regress it for every corporate-proxy user** — and it would contradict B2, which adds those names precisely because no consumer may lose a key it has today. B10 therefore adds `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`. Whether Codex reads inherited `ANTHROPIC_*` stays **UNCONFIRMED** — do not assert it in a test. |
| A29 | Claude idle `/usage` plan-limit probe | certified-filtered both branches | **unchanged** | — | None. |
| A30 | Memory curator | A3 + `buildLaneEnv` 15-key blanking | A3 target; blanking retired | **B5**, **B11** | Medium. |
| A31 | Skill-synthesis lanes | A3 + `buildLaneEnv`; unresolvable auth **stalls, never falls back** | A3 target; the stall behaviour is **kept** — it is already rule 6 | **B5**, **B11** | Medium. `lane-runner.env-immutability.spec.ts:169,172` must keep passing. |
| A32 | Cron-triggered LLM call | A3 + isolated snapshot; **degrades to ambient** (`workspace-llm-resolver.ts:329-339`) | **UNCHANGED — the ambient degradation stays** | **none (B13 UNSCHEDULED)** | None. **Removal #3 REFUSED at Gate 2 (D-015).** The working degradation is kept by the user's choice; rule 6 no longer refuses. These paths still gain the A3 strip base for their *child env*, which is the part that was never user-gated. |
| A33 | Commit-message generation | as A32 | as A32 — **unchanged** | **none (B13 UNSCHEDULED)** | None, same as A32. |
| A34 | Setup / workspace-analysis agents | as A32; can return `auth: null` → full ambient; scope hardcoded `'mainAgent'` | **degradation unchanged.** The hardcoded `'mainAgent'` scope → explicit `background` scope is **retained** (it is not a capability removal and needs no gate) | **B11** for the scope/child-env part; **none** for the degradation | Low. Reduced from High: the gated half is refused, the ungated half is a scope-naming fix. |
| A35 | Generic background fallback target | ambient **by design** (`authSource:'fallback-active'`) | **UNCHANGED** — rule 4's "resolve the active provider explicitly" was B13's work | **none (B13 UNSCHEDULED)** | None. The capability was already preserved here; only the mechanism would have become explicit, and that half is unscheduled with B13 (D-015 #3). |
| A36 | Task close-out / skill-trajectory harvest | no LLM call, no child | **unchanged** | — | None. UNCONFIRMED whether any LLM step exists. |
| A37 | Conversation / chat title generation | rides the running session | **unchanged** | — | None. |
| A38 | `session-quota-probe` | spawns nothing | **unchanged** | — | None. |
| A39 | `fix-path` — mutates host `process.env['PATH']` at boot | global PATH write (POSIX only) | **unchanged** — not provider auth | — | Low. But it is why "the parent env" is a moving target; `hostEnvAllowlist()` reading `PATH` late keeps today's behaviour. |
| A40 | Remote machines (SSH) | implicit / spread locally; **nothing crosses to the remote host** | **unchanged** | — | None. |

**Also migrated, not a Table A row:** `secureMcpServersDelivery`'s `options.env ?? process.env`
(`mcp-servers-delivery.ts:155`, `:187`) → a **required** env parameter (**B12**).

---

## Open decisions

**The user decides every item in this section. A reviewer may not approve any of them.**

### O-1 — Policy for provider env inherited from the user's shell — **SETTLED BY THE USER (D-013, D-014)**

> [!IMPORTANT]
> **O-1a → (ii)**: an ambient value may configure a **third-party** provider only behind an
> **explicit per-provider opt-in**. Not (i) keep-as-is, not (iii) refuse-entirely. This is the
> decision revision 1's precedence rule 5 had been quietly pre-empting (SC-2); rule 5 is now written
> to match **(ii)** rather than to assume either extreme.
> **O-1b → (i)** generalise the capture — **and per D-017 it is generalised to the whole strip set,
> not merely 15 keys, because the provenance model makes the seed load-bearing** rather than a
> consistency nicety.
> **O-1c → (i)** a startup-scoped `AmbientEnvSeed` injected into `ProviderEnvResolver`. Re-verify
> against the merged `AuthManager` after #1719 lands (R5, D-020).
>
> The three-option table below is kept for its reasoning; the live decisions are the three above.

> [!NOTE]
> **Superseding note.** The hotfix (PR #1719) already implemented capture-once for the three
> credential variables: `AuthManager.ambientAuthEnv` + `captureAmbientAuthEnv()`, `??=` on first
> use, returning a copy, invoked from `doConfigureAuthentication` and from the top of
> `clearAllAuthEnvVars()`. That is option (a) below, shipped. The three-option table that follows
> was written before #1719 and is kept for the reasoning; **the live decision is now the narrower
> set in "What is actually still open", immediately after it.**

Today (post-#1719): captured once from the host process's launch environment, then owned.
Before #1719: re-read at every configure. `doConfigureAuthentication` snapshots `ANTHROPIC_API_KEY`,
`ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` from `process.env` **before** wiping them
(`auth-manager.ts:265-269`) and hands the snapshot to every strategy (`:311`). Three other sites
read the live global directly: `active-provider-resolver.ts:45`,
`workspace-provider-profile-resolver.ts:101`, `keyless-api-key-auth-migration.ts:33`.
The hotfix closes the *cross-provider* abuse of this channel; the broader policy is still open.

| Option | Behaviour | Trade-off |
| --- | --- | --- |
| **(a) Seed once at startup, then own it** *(recommended)* | Capture the three names **once**, at startup, into an immutable `AmbientEnvSeed`. It participates only at precedence rule 5 and only for direct Anthropic. Ptah never writes or deletes a provider var in `process.env` again. | Keeps the headless/CI workflow `api-key.strategy.ts:580` calls universal. Makes the seed a single, inspectable, testable input instead of a value re-read at every configure. **Cost**: a user who changes their shell export and expects the running app to notice must restart. Today they would be noticed on the next configure — so this is a real, if small, regression. |
| **(b) Ignore the shell entirely** | Only stored credentials configure a provider. Delete `envSnapshot` and the three ambient readers. | Simplest and most predictable; the strongest security posture. **Cost**: breaks headless/CI setups outright and forces `keyless-api-key-auth-migration.ts:33` to stop keeping `authMethod: 'apiKey'` alive, so affected users get prompted for a key. This is the removal in `parity-inventory.md` user impact 3. |
| **(c) Honour continuously, as today** | Keep re-reading `process.env` at each configure. | No behaviour change for anyone. **Cost**: keeps the ambient channel open as a live input, so §3.3's class of defect can recur through a path the hotfix did not close; and it keeps `clearAllAuthEnvVars` deleting the user's own exported variables (`auth-manager.ts:407`, `api-key.strategy.ts:433`), which is itself a defect. |

**Recommendation: (a).** It preserves the workflow, removes the recurring-input hazard, and makes
the one remaining ambient influence explicit and unit-testable. It also lets Ptah stop deleting
variables the user set, which (c) cannot.

#### What is actually still open after PR #1719

Option (a) is shipped for the three credential variables, so the remaining decisions are:

| # | Question | Options | Recommendation |
| --- | --- | --- | --- |
| **O-1a** | **Should a shell `ANTHROPIC_AUTH_TOKEN` be allowed to configure a *third-party* provider at all?** This is #1719's own stated residual risk. A corporate gateway token exported for direct use is indistinguishable from a deliberate credential for a provider keyed to the same variable, and `ANTHROPIC_AUTH_TOKEN` is the registry default for nearly every provider (`provider-registry.ts:400`). | **(i)** Keep it — preserves the openclaw/headless flow (`auth-strategy.types.ts:60-66`) exactly as #1719 left it. **(ii)** Require an explicit opt-in per provider (a settings flag or a provider-scoped env name) before an ambient value may configure a third party. **(iii)** Refuse entirely — only stored keys configure a third party. | **(ii)**, as the only option that keeps the headless capability working while making attribution deliberate rather than accidental. **(iii)** is the strongest security posture but breaks the capability #1719 deliberately preserved. **This is user-reserved and genuinely undecided.** |
| **O-1b** | **Generalise the capture from 3 variables to the full `AUTH_ENV_KEYS` set (15)?** #1719 captures only the credential three. The 12 tier keys can also be present in a user's shell. | **(i)** Generalise to all 15 and fold the capture into the resolver as an immutable `AmbientEnvSeed` input. **(ii)** Leave it at three. | **(i)**. Consistency with the single-key-set principle, and it removes the last hand-maintained subset. Low risk — the tier keys are not credentials. |
| **O-1c** | **Where does the capture live once the singleton retires (B14)?** #1719 put it on `AuthManager`, which B14 dismantles. | **(i)** Move it to a startup-scoped `AmbientEnvSeed` provider injected into `ProviderEnvResolver`. **(ii)** Keep it on whatever replaces `AuthManager`. | **(i)**. It makes the seed an explicit resolver input, which is what precedence rule 5 already assumes. Mechanical, not a policy choice — recorded here so B14 does not silently drop #1719's fix. |

**A hard constraint B14 must honour**: #1719's capture-once is sound *only because* Ptah no longer
writes these variables globally — whatever `process.env` holds before the first wipe is purely
shell-provided and cannot be a value Ptah round-tripped. Any batch that reintroduces a global
write, even temporarily mid-refactor, breaks that reasoning. Our plan writes no globals, so this
holds, but it must be re-checked if a batch is reordered.

### O-2 — Capability removals — **SETTLED BY THE USER (D-015): 2 of 6 approved**

> [!IMPORTANT]
> **APPROVED**: #1 `clearAllAuthEnvVars`/`clearAllTierEnvVars` and #2 `clearLeakedProviderIdentity`
> — both only landing **with or after** the sanitized base, which was this plan's own ordering
> constraint and the user upheld it.
>
> **REFUSED — these capabilities stay exactly as they are today**: #3 `WorkspaceLlmResolver` ambient
> degradation (B13 **unscheduled**), #4 `CURSOR_API_KEY` shell-first precedence (B16
> **unscheduled**), #5 ambient `ANTHROPIC_API_KEY` reaching the opencode/pi lanes, #6 the user's own
> ambient `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` reaching lane children.
>
> #5 and #6 are what forced the strip model to become **provenance-based** rather than name-based —
> see `## Two env models`, the authoritative composition (D-016), and D-017 on the seed's key space.
> The conditional removal is resolved by O-6 (D-018): the positive fix ships, so nothing is lost.

Settled by the user: the cross-provider ambient fallback is removed (hotfix).

> **corrected in revision 2 (R-K / SR-5).** Revision 1 said "the **five** `remove-proposed` rows"
> and listed `envSnapshot` among them. **D-011 already downgraded `envSnapshot` from
> `remove-proposed` to `move`**, because #1719 converted it from a repeatedly-read global into a
> capture-once seed (O-1 option (a) shipped), so it is no longer a capability this plan proposes to
> delete. That reduced the count to **four** and was never propagated — `parity-inventory.md`
> §User impact row 3 was updated but §Count and this section were not, so the documents
> contradicted each other. All three now say four, and `envSnapshot`'s user-reserved remainder is
> carried as **O-1a**, not as a removal.

**Still requiring the user — four pre-existing removals:**

1. `clearAllAuthEnvVars` / `clearAllTierEnvVars` (`auth-manager.ts:404-409`, list `:65-69`;
   `provider-models.service.ts:1382-1391`).
2. `clearLeakedProviderIdentity` (`sdk-query-runner.service.ts:140-171`).
3. `WorkspaceLlmResolver`'s ambient degradation (`workspace-llm-resolver.ts:329-339`).
4. `CURSOR_API_KEY` ambient-first precedence (`cursor-cli.adapter.ts:253-268`).

**Plus two new removals surfaced by revision 2**, both consequences of making the ambient base
explicit rather than wholesale:

5. Ambient **`ANTHROPIC_API_KEY`** no longer reaching the opencode/pi lane children —
   `parity-inventory.md` row **I.5**, decision **O-5**.
6. A user's own ambient **`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN`** no longer reaching any
   lane child (the corporate-gateway case) — row **I.17**, decision **O-7**.

   **Stated plainly, because it looks odd in this list:** removal 6 *is* this task's core intent —
   "a lane cannot inherit another provider's routing" is failure scenario 3 and the headline fix.
   Revision 1 treated it as self-evidently in scope and never surfaced it; the review did not flag
   it either. It appears here because the rule in this repository is that **every** capability
   removal goes to the user, and this one is genuinely user-visible for gateway users. The
   recommendation is unambiguous — option (i), strip always — and it is the only option under which
   the task achieves its goal.

~~**Total: six user-gated removals, plus one conditional on O-6.**~~

> [!IMPORTANT]
> **SETTLED AT GATE 2 (D-015). Zero removals await the user.** Of the six: **2 APPROVED**
> (`clearAllAuthEnvVars`/`clearAllTierEnvVars`, and `clearLeakedProviderIdentity` — both only with
> or after the sanitized base), **4 REFUSED** (#3 `WorkspaceLlmResolver` → B13 unscheduled,
> #4 `CURSOR_API_KEY` → B16 unscheduled, #5 ambient `ANTHROPIC_API_KEY`, #6 the user's own ambient
> `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN`). The conditional (I.7 / O-6) is **discharged**: B7's
> threading ships in the same PR as the deletion (D-018), so nothing is lost.
>
> **Note on #6 specifically**: the text immediately above recommends "option (i), strip always" and
> calls it "the only option under which the task achieves its goal". **The user chose otherwise, and
> the task still achieves its goal** — because D-016 makes the strip provenance-based, so Ptah-written
> and stale values are still removed while the user's own survive. The recommendation is left above
> as the record of what was advised; it is **not** the decision.

Each had a plain-language user-impact note in `parity-inventory.md` `## User impact`, which now
carries the Gate 2 outcome table at its head.

~~**Recommendation**: approve all five~~ — **superseded by the user's decision (D-015): 2 approved,
4 refused. The recommendation is kept only as the record of what was advised.** It did correctly
anticipate the outcome in one respect: **gate the `WorkspaceLlmResolver` one (B13) and the
`CURSOR_API_KEY` one (B16) behind their own batches** so they can be deferred without blocking the
rest. Removals 1 and 2 are strictly internal **once the strip base lands** — removal 2 in
particular is a hard ordering constraint, not a judgement call: deleting
`clearLeakedProviderIdentity` before the strip base reopens the exact defect its own rationale at
`sdk-query-runner.service.ts:150-154` describes.

### O-3 — One PR or a staged series — **SETTLED BY THE USER (D-012): the staged series, as recommended**

> [!NOTE]
> **Approved at Gate 2**: PR-1 = B1, B2, B4, B5 · PR-2 = B6, B7, B8, B9, B10 · PR-3 = B11, B12,
> B14a-e, B15. **B13 and B16 are not deferred-but-planned any more — they are UNSCHEDULED**, because
> the user refused removals #3 and #4 (D-015). B17 remains flagged, not scheduled.
> PR-1 may not open until B0's merge gate clears (D-020).
>
> ### Issue linkage in PR bodies — **mandatory, D-021**
>
> | PR | Issue line in `## Summary` |
> | --- | --- |
> | **PR-1** | `Part of #1715` |
> | **PR-2** | `Part of #1715` |
> | **PR-3** | `Closes #1715` |
>
> **Only PR-3 may use a closing keyword.** `Closes`/`Fixes` on PR-1 or PR-2 would make GitHub
> auto-close #1715 on merge while the Claude chat and one-shot children still spread the host env
> (B11) and two providers still cannot both be correct (B14) — the state this section already
> describes under "**NOT closed by PR-2**". The issue would then read as fixed while the defect it
> was filed for is still live.

**Recommendation: a staged series of three PRs**, which the batch breakdown is already shaped for:

> **corrected in revision 2 (R-H / SC-5).** Revision 1's split was not self-contained in three
> ways. **(a)** PR-2 contained **B12**, but B12's own "Depends on: B11" puts B11 in PR-3 — PR-2
> could not build. **(b)** PR-2 claimed to "close #1715" while **B8**'s tier global writes
> (`provider-models.service.ts:858`, `:942`, `:946`, `:949`, `:1159`, `:1366`, `:1369`,
> `:1382-1391`) sat in PR-3, so a global `process.env` provider write survived PR-2 and the issue
> was not closed. **(c)** PR-2 contained B10 with A20's 12-name list, which regresses the Codex
> probe for corporate-proxy users — fixed in B10 itself, see the A28 row.
> **Resolution: B12 moves to PR-3, B8 moves to PR-2.**

1. **PR-1 (foundations, no behaviour change)** — B1, B2, B4, B5. Key set, the **two** base builders
   (`hostEnvAllowlist()` + `providerEnvStripSet()`), value object, resolver. Entirely additive;
   every existing test passes unchanged.
2. **PR-2 (stop every global write; de-leak the CLI lanes)** — B6, B7, **B8**, B9, B10.
3. **PR-3 (scope the carrier; de-leak the Claude children)** — B11, **B12**, B14a-e, B15.
4. **NOT SCHEDULED** — **B13 and B16 are UNSCHEDULED** because the user refused removals #3 and #4
   at Gate 2 (D-015); they are no longer "deferred but planned". **B17** (the `OAuthProxyStrategy`
   teardown) remains flagged for a separate follow-up task.

**What PR-2 closes, precisely** (restated per R-H, because "closes #1715" was overclaimed):

- **Closed by PR-2**: every global `process.env` write of provider auth or routing — the strategy
  writes (B6: `api-key.strategy.ts:431-433`, `local-native.strategy.ts:143-144`,
  `local-proxy.strategy.ts:91-92`), the RPC writes (B7: `llm-rpc-app.handlers.ts:423`, `:493`) and
  the 12 tier writes (B8). Plus: provider auth and routing stop reaching the **CLI lane** children
  (B9) and the Codex usage probe adopts one policy (B10). After PR-2 the invariant "**nothing writes
  `process.env` for provider auth/routing**" holds.
- **NOT closed by PR-2**: the Claude **chat and one-shot children** still spread the host env
  (`sdk-query-options-builder.ts:2014`, `sdk-query-runner.service.ts:784`) until **B11** in PR-3,
  and two providers still cannot both be correct until **B14** retires the single slot
  (`auth-manager.ts:87`, `:80`, `:204-214`). So PR-2 closes the "**leaks keys globally**" half of
  #1715's title and the third-party-lane half; the "**and to third-party providers**" half for the
  Claude children, and the concurrency fix, land with PR-3. **#1715 is fully closed at the end of
  PR-3, not PR-2.**

Rationale, unchanged: PR-2 is the larger user-visible fix and should not wait behind PR-3's blast
radius; PR-3 touches the `IAuthEnvProvider` port and therefore 44 files (R5 — a grep count, not a
graph). One PR would make a bisect across foundations, leak-closure and carrier-scoping impossible.

### O-4 — Standalone credential-disclosure fix — **SETTLED BY THE USER: yes.**

It ships first, separately, on `fix/provider-key-env-fallback-leak`. Recorded as decided.

### O-5 — **SETTLED BY THE USER (D-015): NO — it is NOT stripped. The capability stays.**

> [!IMPORTANT]
> A shell `ANTHROPIC_API_KEY` **keeps reaching** the opencode and pi lane children. The removal was
> refused. Mechanism: the name **is** in the registry-derived strip set, so a Ptah-written value is
> removed at step 1, and the **user's own** value is restored at step 2 from the ambient seed
> (`## Two env models`, D-016/D-017). The opencode/pi detection lists need no edit, so B9 acceptance
> criterion 3 no longer carries an exception.

**Why this is a decision and not an impact note.** Under the strip model (R-A) the user's own
third-party keys keep flowing to opencode and pi. `ANTHROPIC_API_KEY` is the one key on both
adapters' sign-in lists that is **Ptah-owned**: it is `PROVIDER_INFO.anthropic.envVar`
(`llm-rpc-app.handlers.ts:64`), it is what `llm:setApiKey` writes globally at `:423`, and it is
`AUTH_ENV_KEYS[0]`. Leaving it out of the strip set would mean Ptah's own Anthropic credential
keeps reaching two third-party CLIs — the precise defect #1715 names. Putting it in the strip set
costs a real capability for one group of users. The user owns that trade.

It is the **first entry** of both detection lists: `opencode-cli.adapter.ts:122` and
`pi-cli.adapter.ts:123`.

| Option | Behaviour | Trade-off |
| --- | --- | --- |
| **(i) Strip it** *(recommended)* | `ANTHROPIC_API_KEY` is in `providerEnvStripSet()` and never reaches an opencode or pi child. | **Gain:** Ptah's Anthropic credential stops reaching two third-party CLIs, which is the issue's own stated hazard and the generalisation of the existing #1582 refusal at `api-key.strategy.ts:491-495` ("a global `process.env` write here would leak this key to every child process the host spawns, including unrelated CLI lanes"). **Cost:** a user who deliberately exports `ANTHROPIC_API_KEY` in their shell **to drive opencode's or pi's own Anthropic provider** loses that; the lane reports signed-out (opencode) and they must configure the key inside opencode instead. |
| **(ii) Keep it flowing to opencode/pi only** | A per-lane strip-set exemption for these two adapters. | **Gain:** nothing is lost for anyone. **Cost:** the exemption is exactly the shape of the leak — a named carve-out that lets an Anthropic credential into a third-party CLI, which the next reader will not be able to distinguish from the defect. It also cannot distinguish a key the *user* exported from one Ptah wrote, until B7 lands and removes the Ptah write. |
| **(iii) Keep it, gated on a visible setting** | Flows only with an explicit per-lane opt-in. | **Gain:** preserves the capability deliberately rather than accidentally. **Cost:** a new user-facing setting for a narrow case; `## Out of scope`'s own rule against speculative options argues against it unless the user says the case is real. |

**Recommendation: (i).** **In plain language:** *you gain* that your Anthropic key stops being
handed to the opencode and pi binaries behind your back. *You lose* the ability to sign opencode or
pi into Anthropic by exporting `ANTHROPIC_API_KEY` in your shell — if you do that today, you will
need to configure the key in opencode or pi directly after this change.

### O-6 — **SETTLED BY THE USER (D-018): the positive fix ships, in the SAME PR as the deletion.**

> [!IMPORTANT]
> B7's per-lane injection of the stored OpenRouter/Z.ai key ships **in the same PR** as the removal
> of the `llm-rpc-app.handlers.ts:423` global write — **no capability gap between PRs**. The two
> halves of B7 are therefore **inseparable**; a PR that deletes `:423` without the threading must
> not be opened. The "accept the loss" alternative is refused. Also reviewer input R3.

**Context (BD-3, coordinator-verified).** `OPENROUTER_API_KEY` appears in exactly **three
non-spec files**: the two detection lists (`opencode-cli.adapter.ts:124`,
`pi-cli.adapter.ts:130`) and `llm-rpc-app.handlers.ts` as `PROVIDER_INFO.openrouter.envVar`
(`:70`; `z-ai` is `Z_AI_API_KEY` at `:76`), written globally at `:423`. **Nothing else delivers a
Ptah-stored OpenRouter or Z.ai key into an opencode or pi child.** So the global write at `:423`
*is* what makes a key the user typed into Ptah work in those lanes, and deleting it alone is a
capability removal — not the "behaviour-preserving" change `parity-inventory.md` correction 5
claimed (corrected there; it is behaviour-preserving **only for the SDK strategies**, which read
secret storage at `api-key.strategy.ts:471` and `:575`).

**B7 is therefore rewritten to do the positive fix** (delete the global write **and** thread the
stored key into the two lanes through `options.env`), so nothing is lost. This decision exists only
for the case where that threading is deferred.

| Option | Behaviour | Trade-off |
| --- | --- | --- |
| **(i) Do the positive fix in B7** *(recommended)* | The opencode and pi adapters read the stored key from secret storage and pass it in `options.env` for **their own** provider. | **Gain:** the capability is fully preserved and the global write still dies, so detection and the child env agree. **Cost:** B7 stops being the "independent of every other batch, shippable alone" one-line deletion it was in revision 1; it grows two adapter edits in `@ptah-extension/cli-agent-runtime` and therefore a second project in its verify list. |
| **(ii) Accept the loss** | Delete `:423` and do nothing else. | **Gain:** B7 stays a two-line deletion. **Cost:** a user who typed an OpenRouter or Z.ai key into Ptah's own UI finds that opencode and pi no longer see it. They must export it in their shell or configure it inside opencode — and `llm:setApiKey` silently stops having the side effect they were relying on. |

**Recommendation: (i).** **In plain language:** *you gain* nothing visible from (i) — it simply
keeps working what works today, while the credential stops being broadcast through the process
environment. If (ii) is chosen instead, *you lose* the ability to enter an OpenRouter or Z.ai key
once in Ptah and have the opencode and pi lanes pick it up.

### O-7 — **SETTLED BY THE USER (D-015): NO — the user's own values are NOT removed.**

> [!IMPORTANT]
> A user's own shell `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` **keep reaching lane children**
> (the corporate-gateway case). The removal was refused. This is the decision that made the strip
> model **provenance-based**: only values **Ptah** resolved or wrote for another provider or scope
> are removed, and the user's own are restored from the ambient seed — never from live
> `process.env` (D-016).
>
> **Accepted consequence, stated openly**: a user with an ambient `ANTHROPIC_BASE_URL` who selects
> Claude OAuth has that OAuth traffic routed through their ambient gateway, because the OAuth
> resolution deliberately does not emit a canonical base URL that would override it — emitting one
> would defeat this very decision. The authorised **non-removing visible diagnostic** (B15) is what
> keeps it observable. Recorded as an accepted risk in `## Risks and rollback`.

**Why it is new.** Under revision 1's allowlist model this question did not arise: *nothing*
ambient reached the child. The strip model makes it explicit, and it is distinct from **O-1a**.
O-1a asks whether an ambient value may **configure a third-party provider inside Ptah**. O-7 asks
whether an ambient value may **reach a lane child's own environment**. A user running a corporate
Anthropic gateway exports `ANTHROPIC_BASE_URL` (and often `ANTHROPIC_AUTH_TOKEN`) so that *every*
tool on their machine routes through it. Both names are in `providerEnvStripSet()` — they are the
leak — ~~so that user's lane children lose the gateway routing~~ **which under the chosen option (ii)
removes only a value *Ptah* put there; the user's own is restored from the seed, so the gateway
keeps working.**

> [!IMPORTANT]
> **THE USER CHOSE OPTION (ii), not the recommended (i)** (D-015 #6 / D-016). The table below is
> therefore the record of the choice, not an open question. Option (ii) is exactly the
> provenance-based composition now specified in `## Two env models`, with one refinement: rather
> than *comparing* a live value against the seed, the implementation **deletes every provider name
> and then restores from the seed** — same outcome, but it cannot be fooled by a value that merely
> happens to equal the seed, and it keeps `stripProviderEnv` a pure name-based function.
>
> **Option (ii)'s stated cost is real and was accepted**: correctness now depends on the seed being
> trustworthy, which re-couples this design to #1719's hard constraint that capture-once is sound
> *only because* Ptah writes no provider globals. That coupling is carried as risks **R-G1**
> (reading live `process.env` instead of the seed) and **R-G2** (a reordered batch) in
> `## Risks and rollback`, and is the reason `composeChildEnv` takes the seed as a **required**
> parameter.

| Option | Behaviour | Trade-off |
| --- | --- | --- |
| **(i) Strip always** *(was recommended; NOT chosen)* | Both names are removed from every ambient child base; only a resolved env can set them. | **Gain:** the invariant is simple and testable, and it is the only option under which "a lane cannot inherit another provider's routing" is actually true (failure scenario 3). **Cost:** a corporate-gateway user's lane children stop routing through the gateway unless Ptah's own provider profile is configured for it. **This cost is what the user declined to pay.** |
| **(ii) Strip only values Ptah wrote** — **✅ CHOSEN BY THE USER (D-015 #6, D-016)** | ~~Compare against~~ **delete all provider names, then restore from** the startup `AmbientEnvSeed` (#1719's `captureAmbientAuthEnv()`), so only the user's own values survive. | **Gain:** preserves the gateway case exactly, and the core fix still holds — a Ptah-written or stale value reaches no child. **Cost (accepted):** correctness depends on the seed being trustworthy, and #1719's own hard constraint (recorded under O-1) is that capture-once is sound *only because* Ptah no longer writes these variables — this re-couples the two and makes a reordered batch able to break it silently. Carried as **R-G1** and **R-G2**. |
| **(iii) Keep both, strip only the credential keys** | `ANTHROPIC_BASE_URL` always flows. | **Gain:** no routing regression at all. **Cost:** this is failure scenario 1 (stale routing after a provider switch) left open by design; `ANTHROPIC_BASE_URL` is what points a child at a third party, so keeping it defeats the main fix. |

**Recommendation: (i).** **In plain language:** *you gain* a guarantee that no CLI lane and no
background run can pick up another provider's endpoint or token from the environment. *You lose*
it if you run a corporate Anthropic gateway by exporting `ANTHROPIC_BASE_URL` in your shell — after
this change you would configure that gateway as a provider in Ptah instead, and the lanes would get
it from there.

---

## Batch breakdown

Batches are file-disjoint and ordered so the tree is green after every one. All commands use the
verified Nx project names.

> **Two corrections in revision 2.**
> 1. **File-disjointness has two documented exceptions**, both of which must serialize rather than
>    run in parallel: **B7 and B9** now both edit `opencode-cli.adapter.ts` and `pi-cli.adapter.ts`
>    (R-C gave B7 the key-threading work), and **B14b and B15** both edit `auth-manager.ts` (as
>    revision 1 already noted for B14/B15).
> 2. **"Green after every one" is only true because of B6's compatibility carrier** (R-D / SC-1).
>    Revision 1's B6 dropped `AuthConfigureContext.authEnv` and changed `configure` to return
>    values while leaving `auth-manager.ts:308-313` untouched, so B6, B8 and B11 could not be green
>    independently and B14 was where the two halves reconnected. See the R-D box in B6.

> **Verification rules — reproduce verbatim in every lane brief.**
> - Inner loop, after each batch of edits:
>   `npm run verify -- --related -p <projects>`
>   then separately `npm run verify -- -t lint,typecheck -p <projects>`.
> - **Never** workspace-wide. **Never** `build`, `serve`, `dev`, `e2e` or `package`.
> - **CLI lanes run ONLY focused checks**:
>   `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
>   `npx tsc --noEmit --project <tsconfig>`, `npx eslint <changed files>`.
>   Lanes never run `npm run verify`, never run `nx`, and never run git.
> - After an Angular template change only:
>   `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. **No batch here changes a
>   template, so no batch runs it.**
> - Electron first. `@ptah-extension/platform-cli` and `@ptah-extension/cli-engine` must keep
>   working (verified: neither references `AuthEnv` or the routing vars, so they need a typecheck
>   only).
> - Batches in the same project may be *edited* in parallel but their **checks must serialize** —
>   CLAUDE.md: do not start a check of a project while a lane edits files of that project.

### B0 — (not ours) hotfix merges — **a real blocking precondition (R-K)**

`fix/provider-key-env-fallback-leak` lands on `main`. Every batch below rebases onto it.

> **corrected (R-K).** **PR #1719 is OPEN and unmerged** (`state: OPEN`, `mergedAt: null`, head
> `901698c9c2`). This batch is therefore a **gate, not a note**. Two acceptable paths, and the
> coordinator must pick one before PR-1 opens:
> 1. **Wait for #1719 to merge**, then branch PR-1 from `main`; or
> 2. **branch PR-1 off `fix/provider-key-env-fallback-leak`** and rebase onto `main` once #1719
>    merges.
>
> **Every batch below states its baseline as "the post-hotfix tree". Until #1719 merges, that is a
> *branch*, not `main`.** A batch that takes `main` as its baseline will read pre-hotfix source and
> will re-add work #1719 already did — most damagingly in `api-key.strategy.ts`, where B6 edits
> lines adjacent to the hotfix's (see R2).

> [!CAUTION]
> **RESOLVED AT GATE 2 (D-020) — path 1, and it is a hard stop.**
>
> The user is taking **#1719 through one more fix** before merging it: per a CodeRabbit review,
> **remove-key must invalidate the ambient capture**, via a new `AuthManager` invalidation method.
> The user merges #1719 and **then notifies this session**.
>
> **B1 DOES NOT START until both of these are true:**
> 1. the user's merge notice has arrived, and
> 2. this branch has been **rebased onto `main`** (reviewer input **R5**).
>
> Documentation updates (this plan, `parity-inventory.md`, `decisions.md`) proceed **now**; no source
> file is touched before the notice. Branching off `fix/provider-key-env-fallback-leak` (path 2) is
> **no longer an option** — the extra fix means that branch's head is not the final baseline.
>
> **On rebase, before B1, re-verify two things against the merged `AuthManager`** (R5):
> - **O-1c** (D-014) — where the capture lives, now that #1719's shape has changed again;
> - **the D-016 provenance constraint** — the new invalidation/re-capture path must not be able to
>   capture a **Ptah-written** value. It is safe only while no batch writes a provider global, which
>   is this plan's existing hard constraint. The invalidation path is new surface for that
>   constraint, so it is checked explicitly rather than assumed.

### B1 — One runtime key set, inseparable from the type

- **Write**: `libs/shared/src/lib/types/auth-env.types.ts`, plus the `libs/shared` barrel export.
- **Read**: `sdk-model-service.ts:132-181`, `auth-manager.ts:64-69`,
  `provider-auth-resolver.ts:68-73`, `sdk-query-runner.service.ts:140-144`.
- **Contract**: adds `AUTH_ENV_KEYS`, `AuthEnvKey` and the bidirectional exhaustiveness assertion.
  **Changes no behaviour and deletes no existing export** — the three old lists are removed by the
  batches that own their files.
- **Depends on**: B0.
- **Verify**: `npm run verify -- --related -p @ptah-extension/shared` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/shared,@ptah-extension/auth-providers,@ptah-extension/agent-sdk`.
- **Accept**: adding a field to `AuthEnv` without the tuple is a compile error, and vice versa
  (proved by a deliberately-broken local edit, reverted). `AUTH_ENV_KEYS.length === 15`,
  **and `new Set(AUTH_ENV_KEYS).size === 15`** (R-L: `Exact` collapses duplicates in the `keyof`
  union, so one name twice plus one missing passes both `Exact` and the length check).
  The exhaustiveness const is **`export`ed** (R-L) — as an unused local it would fail
  `noUnusedLocals` and break the build it exists to protect. **No
  `ALL_TIER_ENV_KEYS ⊆ AUTH_ENV_KEYS` assertion** (R-L: vacuous, see `## Key set and sanitization`).

### B2 — The two base builders: one shared allowlist **and** one provider strip set

> **Rescoped in revision 2 (R-A).** B2 was "one shared host-env allowlist". It now produces **two
> artifacts**, because the plan has two env models (see `## Two env models`). The allowlist half is
> unchanged in intent; the strip set is new and is what the ambient paths consume.

- **Write**: new `libs/backend/agent-sdk/src/lib/helpers/host-env-allowlist.ts` (exports **both**
  `hostEnvAllowlist()` and `providerEnvStripSet()` / `stripProviderEnv(base)` — one module so the
  disjointness invariant is checkable in one place);
  `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.ts` (becomes a caller of
  `hostEnvAllowlist()`).
- **Read**: `build-safe-env.ts:46-87`, list `:50-81`; `claude-certified-launch.ts:14-62`;
  `codex-app-server-process.ts:255-274` (fold `:263`, filter `:267-271`, explicit add-back `:273`);
  `antigravity-cli-usage.source.ts:97-112`; `kimi-cli-usage.source.ts:77-92`;
  `libs/backend/acp-runtime/src/lib/acp-spawn-env.ts:25-26` (the existing case-fold helper —
  **note the corrected path**, R-I); `auth-env.types.ts` (B1's `AUTH_ENV_KEYS`);
  `sdk-query-runner.service.ts:140-144` (`PROVIDER_IDENTITY_ENV_KEYS`);
  `provider-auth-resolver.ts:68-73` (`CHAT_AUTH_KEYS`).

- **Contract — artifact 1, `hostEnvAllowlist()`**: platform keys only.
  **Invariant: no provider-auth, provider-identity *or provider config-location* name may ever
  appear on it.** Three categories, not two — **corrected (R-K / SR-2):** revision 1's invariant
  was "no provider-auth or provider-identity name", which left config-location variables
  (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `KIMI_CODE_HOME`, any antigravity equivalent)
  **unassigned** — they are neither credentials nor identity, and lane children legitimately read
  them. A consumer that needs one adds it back explicitly, following the existing correct pattern
  at `codex-app-server-process.ts:273`.
  - It starts as `buildSafeEnv`'s current **32** names (verified by re-reading `:50-81` in full in
    revision 2 — the count is correct) **plus** the proxy/cert names the certified list carries and
    `buildSafeEnv` lacks: `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`,
    `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`, `PATHEXT`, `TZ`, `COLORTERM`, **and `SYSTEMDRIVE`**
    (R-K / SR-2(a): re-verified absent from `build-safe-env.ts:50-81` and named certified-only by
    research E.1) — so no consumer loses a key it has today.
  - **The union is derived mechanically, not transcribed** (R-K / SR-2(a)): it is built by
    **unioning the two existing source lists in code** (`buildSafeEnv`'s platform names and the
    certified launch list), and a test asserts the result equals the union of those two sources, so
    a later addition to either cannot silently miss the shared list. A hand-copied union is the
    same class of drift the key-set section of this plan exists to prevent.
  - **`claude-certified-launch.ts` is not touched** (digest-pinned, `:407-417`).

- **Contract — artifact 2, `providerEnvStripSet()` / `stripProviderEnv(base)`**: the denylist for
  the ambient paths. **Invariant: exactly the provider auth / routing / identity names, and *no*
  platform name and *no* config-location name.**
  > [!IMPORTANT]
  > **Rewritten after the Gate 2 decision (D-015, D-016, D-017 + reviewer input R1).** The strip
  > set is now **wider**, not narrower, and the capability protection moved from "leave the name
  > out of the strip set" to "restore the user's own value from the ambient seed at step 2". The
  > earlier draft kept third-party keys *out* of the strip set so they would survive; that is
  > superseded, because it could not also remove a **Ptah-written** value of the same name.

  - **Membership — derived from the provider registry (R1)**: every provider's auth-token,
    API-key and base-URL variable name from the provider registry (`provider-registry.ts`, the
    `authEnvVar` / base-URL fields; `:400` is the `ANTHROPIC_AUTH_TOKEN` default), **∪** the 15
    `AUTH_ENV_KEYS` (B1), **∪** the provider-identity names covered today by
    `PROVIDER_IDENTITY_ENV_KEYS` (`sdk-query-runner.service.ts:140-144`) and `CHAT_AUTH_KEYS`
    (`provider-auth-resolver.ts:68-73`). **Derived from those sources in code, never hand-listed** —
    a new provider in the registry must not require a second edit here.
  - **This now includes the third-party key names** (`OPENAI_API_KEY`, `GROQ_API_KEY`,
    `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`,
    `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENROUTER_API_KEY`, `Z_AI_API_KEY`, ...) **and**
    `ANTHROPIC_API_KEY`. They are stripped at step 1 **and restored at step 2 from the ambient
    seed**, so the user's own exports still reach opencode/pi (**O-5 / #5 refused — kept**) while a
    Ptah-written value of the same name cannot survive. **This pairing is mandatory: a
    registry-derived strip set WITHOUT the widened seed of D-017 silently deletes every third-party
    ambient key and breaks exactly the capability the user refused to remove.**
  - **Never** in it: any platform name; and no provider **config-location** name —
    `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME`, any antigravity equivalent
    (stripping `CLAUDE_CONFIG_DIR` would silently relocate an ambient-OAuth user's config to
    `~/.claude` — BD-1's first bullet).
  - **Companion artifact, `AmbientEnvSeed` (O-1b/O-1c as decided, D-014 + D-017)**: captured once
    at startup, **covering every name in `providerEnvStripSet()`** (not 15), immutable, returning a
    copy. It is a startup-scoped provider injected into `ProviderEnvResolver` (O-1c option (i)).
    It is the **sole** source for step 2 of the composition.
  - `stripProviderEnv(base)` returns a **positive** `Record<string, string>`: it **deletes** keys
    rather than setting them to `undefined`, which is the whole point of retiring the
    present-`undefined` contract at `provider-auth-resolver.ts:491-514`.

- **Contract — both artifacts, Windows casing** (R-I / SC-6): both **match case-insensitively and
  emit the ORIGINAL key casing.** Reuse or mirror the existing fold at
  `libs/backend/acp-runtime/src/lib/acp-spawn-env.ts:25-26`. Note that
  `codex-app-server-process.ts:263` folds *and then emits the upper-cased name*; that is
  acceptable for the Codex child but **must not** be copied here, because the ambient paths feed
  children that read `Path` as the host spelled it.

- **Depends on**: B1.
- **Verify**: `npm run verify -- --related -p @ptah-extension/agent-sdk` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/cli-agent-runtime`.
- **Accept**:
  1. `buildSafeEnv`'s output for a fixed `authEnv` and a fixed fake `process.env` is a **superset**
     of today's, with no key removed.
  2. No `AUTH_ENV_KEYS` member and no `*_API_KEY` / `*_AUTH_TOKEN` name can be produced by
     `hostEnvAllowlist()` from a host env that contains all of them.
  3. **The union is mechanical**: `hostEnvAllowlist()`'s name set equals the union of
     `buildSafeEnv`'s platform names and the certified launch list, read from those two sources.
  4. **Disjointness**: `providerEnvStripSet() ∩ hostEnvAllowlist()`'s name set is empty, so the two
     models can never drift into contradiction.
  5. **`stripProviderEnv` preserves the ambient env it must preserve** — the **must-flow** test
     (R1): given a fake host env containing `GH_TOKEN`, `GITHUB_TOKEN`, `SSH_AUTH_SOCK`,
     `AWS_PROFILE`, `GIT_SSH_COMMAND`, `NPM_TOKEN`, **`CLAUDE_CONFIG_DIR`**,
     **`CLAUDE_CODE_USE_BEDROCK`**, **`CLAUDE_CODE_USE_VERTEX`**, **`ANTHROPIC_VERTEX_PROJECT_ID`**,
     `CLOUD_ML_REGION`, `ENABLE_TOOL_SEARCH`, `MAX_THINKING_TOKENS`,
     `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS`, `USERNAME` and `GROK_HOME`, **every one survives**;
     given `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` and the 12 tier keys, **none** survives.
     The `ANTHROPIC_VERTEX_*` / `CLAUDE_CODE_USE_*` / `CLAUDE_CONFIG_DIR` cases are R1's explicitly
     requested must-flow assertions; note they must survive the **strip**, which is step 1 only.
  7. **Registry subset (R1)**: every auth/base-URL variable name the provider registry declares is
     a member of `providerEnvStripSet()`. Asserted by reading the registry, so adding a provider
     cannot leave a name unstripped. Pairs with criterion 8.
  8. **Seed spans the strip set (D-017)**: `AmbientEnvSeed`'s key space **equals**
     `providerEnvStripSet()`. This is the criterion that keeps criterion 7 from silently removing
     the user's third-party keys; the two must be asserted together or not at all.
  9. **Provenance round-trip (D-016) — the behavioural heart of the decision**: with a fake host
     env where `ANTHROPIC_BASE_URL` is the *user's* value, a seed capturing it, and a
     `resolve(scope)` that returns **no** `ANTHROPIC_BASE_URL`, the composed child env contains the
     **user's** value. With the same host env and a `resolve(scope)` that **does** return one, the
     child gets the **resolved** value. With a host env value **absent from the seed** (i.e. one
     Ptah wrote), the child gets **neither** — it is dropped. Three assertions, one per provenance
     class.
  6. **Mixed-case Windows test (R-I — the one that cannot be skipped)**: with
     `platform === 'win32'` and a host env spelled `{ Path: 'C:\\x', SystemRoot: 'C:\\Windows',
     ProgramData: 'C:\\PD' }`, `hostEnvAllowlist()` and `stripProviderEnv()` both emit **`Path`,
     not `PATH`**, and the value is intact. **Dropping `Path` is the first and fatal failure on
     Windows Electron**; with `anthropic_auth_token` spelled lower-case, the strip still removes it.

### B3 — **§3.3, the credential-disclosure path: NOT OUR BATCH**

This is the one explicitly-requested call-out. **The fix for `research-report.md` §3.3 (a
developer's Anthropic key adopted as a third-party provider's bearer token and sent to that
provider) is `api-key.strategy.ts:594-597`, and it is owned by the hotfix on
`fix/provider-key-env-fallback-leak`.**

**Can it ship first and alone? Yes — and per the user's O-4 decision it does.** It is a five-line
deletion in one method of one file, it depends on nothing in this plan, nothing in this plan depends
on it, and it needs no new abstraction. Our batches assume it is already merged. **No batch of ours
edits `api-key.strategy.ts:594-597`, `:607-608` or `:652-653`.**

### B4 — The immutable resolved-env value object and the one composition function

- **Write**: new `libs/shared/src/lib/types/resolved-provider-env.types.ts` (+ barrel); new
  `libs/backend/agent-sdk/src/lib/helpers/compose-child-env.ts`.
- **Read**: `sdk-model-service.ts:229-242` (`buildTierEnvDefaults`),
  `off-thread-process-spawner.ts:252-259`, `provider-auth-resolver.ts:491-522`.
- **Contract**: `ResolvedProviderEnv` is a frozen plain object; `vars` is
  `Readonly<Record<string, string>>` **with no `undefined` values** — enforced at construction, not
  by convention. `composeChildEnv` is the **only** place `buildTierEnvDefaults` is spread.
  Additive: no call site changes yet.
- **Contract — `composeChildEnv` implements the three-step composition of D-016**, and is the only
  place that does:
  `composeChildEnv(hostEnv, ambientSeed, resolved)` =
  `{ ...stripProviderEnv(hostEnv), ...pick(ambientSeed, providerEnvStripSet()), ...resolved.vars }`.
  The `ambientSeed` parameter is **required**, not optional — an optional one would let a call site
  silently skip step 2 and re-break O-5/O-7. For the **allowlist** paths the first argument is
  `hostEnvAllowlist()`'s output instead, and the seed is **not** applied (those paths deliberately
  carry nothing ambient).
- **Contract — Windows case variants (R2)**: before applying a resolved value (step 3) or a seed
  value (step 2), `composeChildEnv` must **delete every case variant** of that key already present
  in the base. On Windows `{ Path, PATH }` or `{ anthropic_base_url, ANTHROPIC_BASE_URL }` can both
  exist in a plain object even though the OS treats them as one name, so a naive spread leaves the
  **old** variant beside the new one and the child's resolution order decides which wins —
  non-deterministically. Follow the existing precedent at `acp-spawn-env.ts:31-34`, which already
  deletes inherited keys whose folded name collides with a `set` key.
- **Depends on**: B1, B2.
- **Verify**: `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/agent-sdk` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/shared,@ptah-extension/agent-sdk`.
- **Accept**:
  1. `structuredClone(resolved)` and `JSON.parse(JSON.stringify(resolved))` both round-trip `vars`
     **losslessly** — the explicit retirement of the four break-modes at
     `provider-auth-resolver.ts:504-514`. Constructing a `ResolvedProviderEnv` with an `undefined`
     value throws.
  2. **The three precedence cases of D-016** (resolved > seed > nothing), as in B2 criterion 9 but
     asserted through `composeChildEnv` itself.
  3. **Mixed-case override test (R2 — explicitly requested)**: with `platform === 'win32'`, a base
     containing `anthropic_base_url: 'http://stale'` and a resolved `ANTHROPIC_BASE_URL:
     'https://real'`, the composed env contains the resolved value and **no** surviving
     lower-case variant — asserted with `Object.keys`, not by value lookup, because a value lookup
     passes even when both keys are present.
  4. Omitting `ambientSeed` is a **compile error** (it is a required parameter).

### B5 — The resolver and its port

> [!IMPORTANT]
> **RESCOPED AFTER PR-1 (D-024, confirmed by the parent). B5 ships its ADDITIVE half only.**
>
> **In PR-1 (done):** the `IProviderEnvResolver` port in `agent-sdk`, the `ProviderEnvResolver`
> implementation in `auth-providers` (per-scope resolution, one cache entry per scope, the
> `resolve()` / `ensureProxy()` purity split), `CuratorProxyManager.getRunningProxy()` (D-028),
> and the DI tokens and registrations. Criterion 2 is met **for the new module**:
> `provider-env-resolver.spec.ts` asserts zero `process.env` references in its code.
>
> **MOVED TO B11 (PR-3):** deleting `provider-auth-resolver.ts:517` and the `buildLaneEnv`
> present-`undefined` contract, and therefore criterion 2 **for the legacy module**. The consumer
> of those sentinels is `sdk-query-runner.service.ts` — migration row A3, which B11 owns — and it
> re-spreads the full ambient `process.env`, relying on present-`undefined` keys to blank it.
> Deleting them in PR-1 would have turned the strip into a **silent no-op** and reopened exactly
> the leak `buildLaneEnv`'s comment at `:486-514` warns about. This is **sequencing inside the
> approved plan, not a scope cut**: PR-1 was approved as "foundations, no behaviour change".
>
> The plan needed a compatibility carrier for B5 and did not give it one — the same shape it
> already documents for B6 (R-D / SC-1). The legacy `ProviderAuthResolver` is that carrier.
>
> **Also corrected in PR-1 (D-026):** the membership rule below says the strip set is "derived
> from the provider registry". That is **necessary but not sufficient**. `ProviderAuthEnvVar` is a
> two-value union (`provider-registry.ts:390`), so the registry can never yield `OPENAI_API_KEY`
> or any other third-party name; registry-only derivation would have satisfied D-017 **vacuously**
> and still deleted every third-party ambient key. The canonical list lives in `libs/shared`.

- **Write**: `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts` (evolve to
  `ProviderEnvResolver`); `libs/backend/agent-sdk/src/lib/auth-env.port.ts` (add
  `IProviderEnvResolver`); `libs/backend/auth-providers/src/lib/di/tokens.ts`.
- **Read**: `provider-auth-resolver.ts` whole file, `auth-manager.ts:249-341`,
  `workspace-provider-profile-resolver.ts:186-192`, `ptah-cli-registry.ts:1553-1589`,
  `sdk-agent-adapter.ts:576-588` (the hexagonal rule).
- **Contract**: `resolve(scope)` is pure with respect to `process.env`.
  ~~the module keeps its current property of **zero** `process.env` references~~
  **corrected (R-G / SC-4): the module does NOT have that property today.**
  `provider-auth-resolver.ts:517` is `const base: Record<string, string | undefined> = { ...process.env };`
  inside `buildLaneEnv` (`:516-522`). **`:517` is therefore part of B5's write set**, not a property
  B5 preserves — the whole `{...process.env}` + present-`undefined` blanking at `:517-520` is
  replaced by the caller supplying its base per `## Two env models`, so the resolver returns only
  the provider's own `vars`.
  - One cache entry per `AuthScope`. An empty `vars` is a first-class result (Codex,
    native-subscription Ptah-CLI providers at `ptah-cli-registry.ts:1570-1572`).
  - The port interface lives in `agent-sdk`; the implementation in `auth-providers`; **no concrete
    import crosses into `agent-sdk`**.
  - **`AuthScope` gains two fields** (R-F): `chat-session` gains `workspacePath`, `lane` gains
    `providerId`. Without them precedence rules 3 and 4 are undecidable for the two busiest scope
    kinds and the resolver would have to become impure to compensate. See
    `### Where "the declared provider" comes from, per scope kind`.
  - **O-1a must stay expressible by configuration, not by an edit** (R-E): write the ambient-seed
    branch so options (i) keep / (ii) per-provider opt-in / (iii) refuse are all reachable without
    changing the resolver's shape.

- **Contract — `resolve()` is pure, `ensureProxy()` is not. They are split** (R-G / SC-4):

  **corrected:** revision 1 called `resolve()` "pure" while the proxy-provider worked example says
  "strategy starts the translation proxy" — a side effect that opens a socket and owns a lifecycle.
  Both cannot be true of one method. The split:

  | Method | Purity | Returns / does | Who calls it |
  | --- | --- | --- | --- |
  | `resolve(scope): Promise<ResolvedProviderEnv>` | **Pure w.r.t. the process env and the network.** Reads the stored profile, secret storage and the ambient seed. | For a proxy provider it returns `vars` containing the proxy URL **the binding already holds**, and refuses (rule 6, named reason) if no proxy is bound yet. It **never starts one**. | every spawn path |
  | `ensureProxy(providerId): Promise<ProxyBinding>` | **Effectful.** Idempotent; starts the proxy only if that provider has none. | Owns the socket and the lifecycle. | **the configure path only** — `AuthManager.doConfigureAuthentication` (`auth-manager.ts:308-313`) today, its B14 replacement after |

  **Proxy-start owner, stated because revision 1 left it unstated**: the **configure path**, not the
  spawn path. A spawn never starts a proxy; it either finds one bound or refuses. This is what makes
  `resolve()` honestly pure and is why B11 can call `resolve(scope)` on a hot path.

  **R4's mitigation is owned by B5** (it was unassigned): proxies stay keyed **by provider, not by
  scope**, reusing the existing binding at `ApiKeyStrategy.allKnownProxies:267-281` and
  `stopProxyIfRunning:291-306`, so per-scope resolution cannot multiply live sockets. The implementer
  must verify this before B5 merges. The teardown gap itself remains **B17**, flagged not scheduled.

- **Depends on**: B4.
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk`
  then `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk`.
- **Accept**:
  1. Resolving scope A (Claude OAuth) and scope B (OpenRouter) yields two independent frozen
     objects; mutating one does not affect the other.
  2. **A file-scoped assertion that the resolver module contains no `process.env` reference at
     all** — **strengthened from "no `process.env` write"** (R-G). The old criterion passed on
     today's source precisely because `:517` is a *read*, which is how the false "zero references"
     claim survived into revision 1. The new criterion fails until `:517` is gone.
  3. `resolve()` performs no proxy start: a proxy provider with no bound proxy **refuses with a
     named reason** rather than opening a socket.
  4. `ensureProxy()` called twice for one provider yields one socket.

### B6 — Stop the global writes in the strategies (**ours, not the hotfix**)

> **Scope narrowed after PR #1719.** The real-credential global writes are **no longer in this
> batch**: `api-key.strategy.ts:607-608`/`:652-653` and `local-native.strategy.ts:211-212` are all
> `OWNED BY HOTFIX (#1719)` and already removed there. What is left for B6 is the **placeholder**
> writes plus the mutation-to-return conversion. B6 therefore no longer closes a credential leak —
> it closes the remaining routing-hint leaks and changes the strategy contract.

- **Write**: `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts`
  (**`:431-433` only** — `configureProxyProvider`, the placeholder pair plus
  `delete ANTHROPIC_API_KEY`, which is issue #1715's original named site; plus returning a value
  instead of mutating the `authEnv` parameter);
  `.../strategies/local-native.strategy.ts` (**`:143-144` only** — the
  `OLLAMA_AUTH_TOKEN_PLACEHOLDER` pair; **`:211-212` is owned by #1719, do not touch**);
  `.../strategies/local-proxy.strategy.ts` (`:91-92`, `LOCAL_PROXY_TOKEN_PLACEHOLDER`);
  `libs/backend/auth-providers/src/lib/auth/auth-strategy.types.ts` (**keep**
  `AuthConfigureContext.authEnv` as an explicitly-documented compatibility carrier — see R-D below;
  rewrite the `:92-93` doc that currently specifies the defect);
  **`libs/backend/auth-providers/src/lib/auth/auth-manager.ts` (`:308-313` only — NEW in revision 2,
  R-D)**.

> **R-D / SC-1 — the compatibility carrier. Read this before touching `configure`.**
>
> Revision 1 had B6 **drop** `AuthConfigureContext.authEnv` (`auth-strategy.types.ts:59`, documented
> at `:58` as "The shared mutable AuthEnv singleton — strategies write their env vars here") and
> change `IAuthStrategy.configure` to return values — while leaving `auth-manager.ts` **out of
> B6's write set**. Verified in revision 2: `auth-manager.ts:308-313` still passes
> `authEnv: this.authEnv`, and `:314-317` consumes **only `result.configured`**, so the return
> value carries nothing. That is an excess-property type error, or — if forced to compile — **no
> env would reach the chat child at all** and the singleton would never be populated. B6 could not
> be green.
>
> **Resolution: the singleton stays as an explicit compatibility carrier through B11.**
> - B6's `configure` **both returns the resolved value AND writes it into the existing carrier.**
>   The carrier write is temporary, labelled as such in the code, and is the *only* reason
>   `AuthConfigureContext.authEnv` survives B6.
> - **`auth-manager.ts` joins B6's write set** (`:308-313`): it keeps passing the carrier **and**
>   starts consuming the return value.
> - **B14 is the only batch that removes the carrier** — `AuthConfigureContext.authEnv`,
>   `this.authEnv` and the temporary write all die there, together, once every consumer reads the
>   resolver.
> - Consequence for the other batches: **B8's "tier values land in the scope's resolved env" is
>   wrong as stated** (the per-scope carrier does not exist until B14) and is corrected in B8;
>   B11's dependency note is corrected the same way.
- **Read**: the three strategy files in full; `api-key.strategy.ts:491-495` (the #1582 rationale to
  generalise); `sdk-model-service.ts:105-117` (`NATIVE_CLAUDE_AUTH_ENV`, whose reason-for-existing
  this batch removes).
- **Contract**: after this batch **no auth strategy touches `process.env`**.

  ~~Verified safe to ship before B11: …~~ **corrected (R-D / SC-1).** The revision-1 argument was
  not wrong, but it was **incomplete in a way that mattered**: it argued only about the *global
  write* and ignored the *return-value change*, which is what actually broke B6's greenness. The
  global-write half is retained because it is still true and still load-bearing:

  > the interactive child reads `ANTHROPIC_BASE_URL` from `effectiveAuthEnv` at
  > `sdk-query-options-builder.ts:2016`, which lands **after** the `process.env` spread at `:2014`,
  > and the strategies write `authEnv` on the line above each global write — so removing the global
  > write changes no resolved value on any traced path. `sdk-query-runner.service.ts:402` prefers
  > `options.env`, which is always set there.

  What makes B6 **actually** safe to ship before B11 is the compatibility carrier above: `configure`
  returns the resolved value **and** writes it into `this.authEnv`, so every existing consumer of
  `getAuthEnv()` (`auth-manager.ts:131-134`) keeps seeing exactly what it sees today.
- **Depends on**: B0 (rebase onto the hotfix **branch** — see the B0 gate), B5. **Must not be split
  across the hotfix's lines.**
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk,@ptah-extension/rpc-handlers`.
- **Accept**:
  1. After any configure of any provider, `process.env['ANTHROPIC_BASE_URL']`,
     `['ANTHROPIC_AUTH_TOKEN']` and `['ANTHROPIC_API_KEY']` are **exactly what the test set them to
     before the call** — including the case where the test set them.
  2. **The user-visible improvement, asserted explicitly (R-K / SR-4)**: B6 removes
     `delete process.env['ANTHROPIC_API_KEY']` at `api-key.strategy.ts:433`, so **Ptah stops
     destroying a variable the *user* set.** A test seeds `process.env['ANTHROPIC_API_KEY'] =
     'user-own-key'`, runs a proxy-provider configure, and asserts the value is **still
     `'user-own-key'`** afterwards. `parity-inventory.md` user-impact row 4 already promises this and
     revision 1 asserted it only implicitly inside criterion 1.
  3. **The carrier still carries**: after a configure, `getAuthEnv()` returns the same values the
     return value carried — the invariant that keeps B8 and B11 green before B14.

### B7 — Stop the RPC global writes

> **Rewritten in revision 2 (R-C / BD-3). B7 is no longer a bare deletion.**
>
> Revision 1 deleted `llm-rpc-app.handlers.ts:423` and called it behaviour-preserving. Verified in
> revision 2: `OPENROUTER_API_KEY` appears in exactly **three non-spec files** — the two sign-in
> detection lists (`opencode-cli.adapter.ts:124`, `pi-cli.adapter.ts:130`) and
> `llm-rpc-app.handlers.ts` as `PROVIDER_INFO.openrouter.envVar` (`:70`; `z-ai` →
> `Z_AI_API_KEY` at `:76`), written at `:423`. **Nothing else delivers a Ptah-stored OpenRouter or
> Z.ai key into an opencode or pi child.** The write is therefore what makes a key the user typed
> into Ptah work in those lanes, and **deleting it alone IS a capability removal.**
>
> It is behaviour-preserving **only for the SDK strategies**, which read secret storage
> (`api-key.strategy.ts:471`, `:575`). `parity-inventory.md` correction 5's "behaviour-preserving"
> wording is corrected there to say exactly that.
>
> **B7 therefore does the positive fix**: delete the global write **and** thread the stored key
> through.
>
> **O-6 SETTLED BY THE USER (D-018): the positive injection ships in the SAME PR as the deletion of
> `:423`. No capability gap between PRs.** The "accept the loss" alternative is **refused**. This
> makes the two halves of B7 **inseparable** — they may not be split across PRs, and a PR that
> deletes `:423` without the threading must not be opened. Also reviewer input **R3**.

- **Write**:
  1. `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts` (`:423`, `:493`) — delete
     both `process.env` lines.
  2. **NEW (R-C)**:
     `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts` and
     `.../pi-cli.adapter.ts` — each reads **its own** provider's stored key from secret storage
     (`IAuthSecretsService.getProviderKey`) and passes it in `options.env` at its `spawnCli` call
     (`opencode-cli.adapter.ts:1048`, `pi-cli.adapter.ts:630`).
- **Read**: `:403-428`, `:457-470` (`persistToAuthSecrets`), `:61-79` (`PROVIDER_INFO`: anthropic
  `:64`, openrouter `:70`, z-ai `:76`); `api-key.strategy.ts:471`, `:575`;
  `opencode-cli.adapter.ts:121-131` (9 keys) and `:690` (detection),
  `pi-cli.adapter.ts:122-131` (8 keys), `:487` (detection) and `:493` (**note: returns `true`
  unconditionally**).
- **Contract**:
  - Delete both `process.env` lines. Auth for the **SDK strategies** is unaffected because
    `persistToAuthSecrets` already writes the carriers they read — **verified**, this corrects
    research F-2/N-11.
  - **The lane delivery is replaced, not removed.** Each adapter passes only **its own** provider's
    key, scoped to that spawn, in `options.env`. It must **not** pass another provider's key, and it
    must not reintroduce a process-wide write.
  - **Scope discipline**: `PROVIDER_INFO.anthropic.envVar` is `ANTHROPIC_API_KEY` (`:64`), so
    `:423` also writes Ptah's **Anthropic** key globally today. That write dies here with no
    replacement threading — deliberately. Threading it into opencode/pi is the thing **O-5**
    forbids by default.
  - Side effect, intended and now *correct* rather than lucky: with the global write gone and the
    key threaded explicitly, **detection (`:690` / `:487`) and the child env agree** — which is the
    resolution of BD-2 together with the strip model.
- **Depends on**: B0. ~~**Independent of every other batch** — shippable alone.~~
  **corrected (R-C):** B7 is no longer independent of `@ptah-extension/cli-agent-runtime`. It is
  still independent of B5/B6/B11/B14, but it now **touches the same two adapter files as B9**, so
  **B7 and B9 must not be edited in parallel** and their checks must serialize (CLAUDE.md: do not
  start a check of a project while a lane edits files of that project). Simplest ordering: B7 then
  B9, both in PR-2.
- **Verify**: `npm run verify -- --related -p @ptah-extension/rpc-handlers,@ptah-extension/cli-agent-runtime`
  then `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/cli-agent-runtime`.
- **Accept**:
  1. `llm:setApiKey` stores the key and leaves `process.env` untouched; `llm:removeApiKey` likewise;
     a subsequent `configureAuthentication` still finds the key.
  2. **Nothing is lost (the BD-3 regression)**: after `llm:setApiKey('openrouter', 'sk-or-test')`,
     an opencode lane spawned through `spawnCli` receives `OPENROUTER_API_KEY === 'sk-or-test'` in
     its `options.env` — **and** `process.env['OPENROUTER_API_KEY']` is `undefined`.
  3. The pi lane receives the same for its own provider and **not** another provider's key.
  4. Ptah's Anthropic key is **not** threaded into either lane (O-5 default).

### B8 — Scope the tier writes

- **Write**: `libs/backend/auth-providers/src/lib/provider-models.service.ts` (`:858`, `:942`,
  `:946`, `:949`, `:1159`, `:1366`, `:1369`, `:1382-1391`).
- **Read**: `:831-860`, `:930-960`, `:1150-1170`, `:1355-1395`; `sdk-model-service.ts:132-181`;
  `rpc-providers.types.ts:38-52` (the scope-discipline comment and its
  "`applyPersistedTiers` has no scope parameter at all" exception);
  `provider-models-cross-provider-contamination.spec.ts:1-31`.
- **Contract**: ~~tier values land in the scope's resolved env~~ **corrected (R-D / SC-1): there is
  no per-scope resolved env until B14.** B8 sits in PR-2; the per-scope carrier arrives in PR-3.
  What B8 actually does:
  - Tier values stop going to `process.env` **entirely** — that is the part that closes the leak and
    it needs no new carrier.
  - They are written into **B6's compatibility carrier** (`this.authEnv`, reached through
    `AuthConfigureContext.authEnv`) **and** returned, exactly as B6 established. When B14 retires
    the carrier, these call sites move to the resolved env with no further behaviour change.
  - `applyPersistedTiers` gains the scope parameter it lacks (flagged at
    `rpc-providers.types.ts:38-52`, whose comment records that it "has no scope parameter at all").
    The parameter is threaded **now**, in PR-2, even though it only becomes load-bearing in PR-3 —
    doing it here is what keeps B14 from needing to touch this file.
  - `clearAllTierEnvVars` (`provider-models.service.ts:1382-1391`) is deleted — with nothing writing
    the globals there is nothing to clear. **User-gated (O-2, removal 1).**
- **Depends on**: B5, B6. **Ships in PR-2** — **moved from PR-3 (R-H / SC-5)**: leaving B8's eight
  global tier writes (`:858`, `:942`, `:946`, `:949`, `:1159`, `:1366`, `:1369`, `:1382-1391`) in
  PR-3 meant PR-2 could not honestly claim to close #1715's "writes keys globally" half, because a
  global provider write survived it.
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk`.
- **Accept**: the TASK_2026_265 contamination regression still passes; **and** opening provider B's
  model picker while a session on A is live leaves A's resolved env byte-identical.

### B9 — Narrow the lane base envs

- **Write**: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts`
  (`:328`, and rename `CLI_CLEAN_ENV` → `CLI_NO_COLOR_ENV` at `:373-377`);
  `.../cli-adapters/provider-session/lane-acp-spawn.ts` (`:20-22`).
- **Read**: `cli-adapter.utils.ts:305-380`; `lane-acp-spawn.ts` whole file;
  `libs/backend/acp-runtime/src/lib/acp-spawn-env.ts:20-43` (**corrected path**, R-I); all
  `spawnCli` callers (`opencode-cli.adapter.ts:1048`, `pi-cli.adapter.ts:630`,
  `antigravity-cli.adapter.ts:553`, `cli-adapter.utils.ts:412`, `cli-stdout-probe.ts:43`);
  `kimi-cli.adapter.ts:35`; `provider-session/lane-acp-spawn.spec.ts:53-59`;
  `provider-owner.resolver.ts:646-653` (the config-home readers);
  `grok.source.ts:17`; `kimi-native-turn-usage.ts:85`; `usage-source-registry.ts:12`.
- **Contract**:
  - **Both base builders start from `stripProviderEnv(process.env)`, NOT `hostEnvAllowlist()`**
    — **corrected (R-A / BD-1 / BD-2).** See `## Two env models`. The lane bases are ambient paths;
    they had no allowlist to be a superset of, which is exactly why the allowlist model was unsafe
    here.
  - **Both base builders apply the full three-step composition of D-016**, via `composeChildEnv`
    with the required `ambientSeed` — not just step 1. **Updated after Gate 2 (D-015/D-016):** the
    user refused removals #5 and #6, so the lane base must *restore* the user's own ambient provider
    values from the seed after stripping. A lane base that stops at `stripProviderEnv()` would
    delete the user's `ANTHROPIC_BASE_URL` (O-7) and their `ANTHROPIC_API_KEY`/third-party keys
    (O-5) — the two removals the user declined. This is the step most at risk of being dropped as
    "an optimisation", so B4 makes the seed parameter mandatory.
  - **Ambient diagnostic (D-016, authorised and non-removing)**: when step 2 restores an ambient
    `ANTHROPIC_BASE_URL` into a lane child, emit the visible redacted diagnostic naming the
    variable, the lane and its shell origin. It **must not** remove or rewrite the value.
    Implementation owned by **B15**; B9 only supplies the call site and the test that the value
    still reaches the child.
  - The rename must be a **rename, not an alias** — leaving `CLI_CLEAN_ENV` as an alias preserves
    the misleading name the research flagged (E.2). No profile gains a `remove` list.
  - **Per-lane config-home threading (R-K / SR-2)**: each lane passes **its own** config-home
    variable explicitly through `options.env`, following `codex-app-server-process.ts:273`:
    `GROK_HOME` (grok), `KIMI_CODE_HOME` (kimi), `CLAUDE_CONFIG_DIR` (claude), opencode via
    `openCodeDataDir()` (already a function — **no env var**, confirmed at
    `provider-owner.resolver.ts:651`), antigravity: **see the precondition below**.

    **Interaction note, stated honestly (applied-with-change).** Under the strip model these
    variables flow through the base *anyway* — they are not in `providerEnvStripSet()` and must
    never be. So SR-2's silent regression (a user with `KIMI_CODE_HOME` pointed at a non-default
    directory losing it, and the lane reading `~/.kimi-code` and looking signed out) **is averted by
    R-A, not by the threading.** The threading is retained regardless, for two reasons: it keeps the
    lane's view and Ptah's own quota/usage capture (`provider-owner.resolver.ts:648`, `:650`;
    `grok.source.ts:17`) provably pointed at the **same** directory, and it means a later decision to
    move any lane to the allowlist model cannot silently reintroduce the regression. The pattern
    already exists in the tree twice: `codex-app-server-process.ts:273` and the existing test
    `claude-ambient-login-status.spec.ts:178` ("passes the allowlist plus `CLAUDE_CONFIG_DIR` and
    never an API key").
- **Depends on**: B2. Benefits from B6/B7 but does not require them. **Serialize with B7** — both
  edit `opencode-cli.adapter.ts` and `pi-cli.adapter.ts` (see B7's corrected dependency note).

  **PRECONDITION (R-K / SR-2) — RESOLVED 2026-12-08, see D-047. The row is closed: there is no
  antigravity config-home variable to thread.** The vendor documentation the adapter already cites
  (`antigravity-cli.adapter.ts:26` → <https://antigravity.google/docs/cli/reference>, plus
  `/docs/settings?tab=cli` and `/docs/install`) documents a **fixed** config home —
  `~/.gemini/antigravity-cli/settings.json`, keybindings beside it, hooks and MCP config under
  `~/.gemini/config/` — and credentials in **the OS keyring**, with no variable or flag that
  relocates any of them. The only path-related control is the `--log-file` flag, which is not an
  env var and moves only the log. So the first horn of the dilemma below holds: `agy` honours no
  home variable, nothing is threaded for it, and `provider-owner.resolver.ts:652`'s bare
  `join(homedir(), '.gemini')` is **not** the latent bug the dilemma's second horn feared — it
  points into the documented tree. B9 keeps the `GROK_HOME` / `KIMI_CODE_HOME` / `CLAUDE_CONFIG_DIR`
  threading and the `openCodeDataDir()` function call, and adds nothing for antigravity.

  *Separate finding from the same evidence, NOT part of B9 (recorded in D-047):* the docs name
  `GOOGLE_GEMINI_BASE_URL` as agy's custom-endpoint variable, and that name appears **nowhere** in
  this repository. Ptah therefore never writes it — no leak — and a user's shell value reaches an
  agy lane untouched, which is the O-7 behaviour the user chose. The gap is only that a Ptah-resolved
  antigravity route could not override a shell value, since the name is not in the strip set. Do not
  add it inside B9; it is a follow-up.

  <details><summary>Original dilemma, kept for the audit trail</summary>

  Revision 2 searched `libs/` for
  `ANTIGRAVITY_HOME`, `GEMINI_HOME`, `ANTIGRAVITY_CONFIG`, `GEMINI_CONFIG_DIR` and
  `ANTIGRAVITY_DATA`: **zero matches.** `provider-owner.resolver.ts:652` falls through to
  `join(homedir(), '.gemini')` **with no env var at all** — unlike the grok (`:648`) and kimi
  (`:650`) branches. So either the antigravity CLI honours no home variable (in which case there is
  nothing to thread and the row is closed), or it honours one this repository never reads (in which
  case the lane needs it threaded and `provider-owner.resolver.ts:652` is itself a latent bug).
  **What would confirm it**: the installed antigravity CLI's own documentation or `--help`, the same
  way `kimi-cli-usage.source.ts:74-75` records that `KIMI_CODE_HOME` was "verified against the
  installed CLI". Do not guess a name.

  </details>
- **Verify**: `npm run verify -- --related -p @ptah-extension/cli-agent-runtime` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime,@ptah-extension/acp-runtime`.
- **Accept**:
  1. **Negative, by PROVENANCE — rewritten after Gate 2 (D-015/D-016).** The assertion is no longer
     "the name is absent" but "**a value Ptah put there is absent**":
     - a provider value present in the **live host env but NOT in the ambient seed** (i.e. one Ptah
       wrote, or a stale one) appears in **neither** `laneAcpBaseEnv()` nor `spawnCli`'s computed
       env — this is the core fix and the whole of failure scenario 3;
     - a provider value present in the **seed** (the user's own) **does** appear — `ANTHROPIC_BASE_URL`
       and `ANTHROPIC_AUTH_TOKEN` per **O-7/#6**, `ANTHROPIC_API_KEY` and the third-party keys per
       **O-5/#5**, all refused as removals by the user;
     - a value the **resolver** returns for the lane's own provider **overrides** the seed value.

     **Note the change from revision 1, twice over**: revision 1 asserted all four names absent;
     revision 2a dropped `OPENROUTER_API_KEY`/`GEMINI_API_KEY` from that list; now **no** provider
     name is asserted absent by name at all. Asserting absence by name would pin exactly the two
     removals the user declined.
  2. **Positive presence, derived non-circularly (R-K / SR-1) — required.**
     Before the edit, record the key set each lane base actually produces today on a realistic
     Windows host env: snapshot `Object.keys(laneAcpBaseEnv())` and `spawnCli`'s computed env on the
     **pre-edit** tree and commit that fixture as `lane-env-baseline.fixture.ts`. After the edit,
     assert **every key in that recorded set is still present except the documented, intentional
     subtractions**, which the fixture lists explicitly as such: the `providerEnvStripSet()` members.
     **Derive the expected set from the recorded baseline, never from `providerEnvStripSet()` or
     `hostEnvAllowlist()` itself**, or the test asserts only that the policy equals itself.

     *Why this is kept even though R-A removes most of its risk*: R1 names this failure mode
     ("silent in a unit test and fatal in Electron") and B2's superset guard does not cover B9,
     because the lane paths had no allowlist to be a superset of. Under the strip model the fixture
     becomes a **stronger** statement than SR-1 originally asked for: it proves the subtraction set
     is *exactly* the strip set and nothing else, which is the whole correctness claim of R-A.
  3. **Detection and the child env agree (R-B, the BD-2 regression) — simplified by the Gate 2
     decision.** For **every** key in `opencode-cli.adapter.ts:121-131` (and
     `pi-cli.adapter.ts:122-131`) seeded in a fake host env **and present in the ambient seed**: the
     value `opencode-cli.adapter.ts:690` reads to report "signed in" is present in the child env
     `spawnCli` computes — **with no exception**. **Updated (D-015): `ANTHROPIC_API_KEY` is no longer
     excluded**, because the user refused removal #5, so the detection list needs no edit and the
     adapter can honour every sign-in it reports. Conversely, a key present in the host env but
     **not** in the seed must be absent from the child **and** must not drive a "signed in" report —
     which is the remaining false-sign-in risk and the reason this criterion still exists.

     **Why no adapter change is needed for the second half, and the ordering it depends on**:
     detection at `:690` reads **live `process.env`**, not the seed. Once B6, B7 and B8 have removed
     every Ptah global write, the live provider names are *by construction* exactly the user's own
     ambient ones — so live `process.env` and the seed agree and detection cannot lie. **This holds
     only while that is true**: if a batch is reordered so a Ptah global write still exists when B9
     lands, detection would report a sign-in from a Ptah-written key while the child correctly does
     not receive it. B6/B7/B8 are all in PR-2 with B9, so the invariant holds as planned — but it is
     an ordering constraint, not an accident, and it belongs with the D-016 provenance constraint in
     `## Risks and rollback`.
  4. `lane-acp-spawn.spec.ts:53-59` is **rewritten** (R-L): it currently asserts the host env
     *passes through* via the `PTAH_LANE_ENV_SPEC: 'host'` fixture (`:54` set, `:56` asserted, `:58`
     deleted). Under the strip model it still passes through — so the rewrite **narrows** it: a
     non-provider fixture key still passes through, and a seeded `ANTHROPIC_AUTH_TOKEN` does not.
  5. No `CLI_CLEAN_ENV` identifier remains anywhere.
  6. Each lane's own config-home variable reaches its child, and no lane receives another lane's.

     **Applied-with-change, 2026-12-08 — see D-052.** The second half is not achievable by
     threading on an ambient path: the host environment carries every config home to every lane
     today, and subtracting them would need the per-profile `remove` lists this contract forbids.
     The threading itself is a no-op under R-A, because a config-location name is excluded from
     `providerEnvStripSet()` by construction, and the only non-redundant form of it — resolving
     `join(homedir(), '.grok')` and setting it — would newly define a variable three third-party
     CLIs currently see undefined. So the criterion ships as a **tested guarantee**: each config
     home reaches the child with the user's own value, and Ptah threads none of them itself, so no
     lane receives a Ptah-chosen home belonging to another.

- **Delivered (2026-12-08)**: one shared builder `cliLaneBaseEnv` in `cli-adapter.utils.ts`, which
  `spawnCli` calls and `laneAcpBaseEnv()` delegates to (D-051); `CLI_CLEAN_ENV` renamed to
  `CLI_NO_COLOR_ENV`; the pre-edit key sets of **both** builders recorded from commit `846e51b785`
  into `provider-session/lane-env-baseline.fixture.ts`, which also holds the `withLaneEnv` helper
  that gives a test separate control of the ambient capture and the live host env — the only way to
  state a provenance assertion at all. Criterion 3's names come from the two detection lists, now
  exported (D-053). The ambient diagnostic stays with B15; B9 supplies the call site only.

### B10 — Codex usage probe adopts the app-server allowlist

- **Write**: `libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.ts`
  (`:659`).
- **Read**: `:647-664`; `codex-app-server-process.ts:255-274`.
- **Contract**: ~~the probe's env is the same 12-name allowlist plus `CODEX_HOME`~~
  **corrected (R-H / SC-5): the 12-name list alone would regress the probe.**
  A20's filter (`codex-app-server-process.ts:267-271`) is exactly `PATH`, `PATHEXT`, `SYSTEMROOT`,
  `WINDIR`, `COMSPEC`, `LANG`, `LC_ALL`, `HOME`, `USERPROFILE`, `TMP`, `TEMP`, `TMPDIR` — **no proxy
  and no cert name.** The usage probe reaches the network; adopting that list verbatim would break
  it for every **corporate-proxy user**, and it would contradict B2, whose whole premise is that no
  consumer loses a key it has today.

  The probe's env is therefore: **A20's 12 names + the proxy/cert names + `CODEX_HOME`** —
  i.e. `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `SSL_CERT_DIR`,
  `NODE_EXTRA_CA_CERTS` added to the anchored set. One vendor binary, one policy — and the policy
  is the **widened** one, applied to both. **Whether A20 itself should also gain them is out of
  scope**: `codex-app-server-process.ts` is `keep`/unchanged in this plan and the app-server lane's
  network behaviour was not measured. Recorded as a follow-up, not folded in silently.
- **Depends on**: B2. File-disjoint from B6/B8/B14 within the same project.
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/codex-runtime`.
- **Accept**: ~~the probe env has at most 13 entries~~ **corrected (R-K / SR-3): drop the count.**
  "At most 13" hard-codes today's Codex allowlist size (12 + `CODEX_HOME`), so if B2 or this batch
  legitimately grows the list — which R-H above requires — the assertion fails for a **correct**
  change. Assert **only** against the shared anchored regex: every key in the probe's env matches
  the anchored allowlist pattern, and `CODEX_HOME` is present. No cardinality assertion.
  **No assertion about what the Codex binary reads** — that stays UNCONFIRMED.

### B11 — Chat and one-shot child envs

- **Write**: `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts` (`:2013-2032`);
  `.../helpers/sdk-query-runner.service.ts` (`:783-798`, delete `:140-144` and `:160-171`);
  **`libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts` `:517` and the whole
  `buildLaneEnv` present-`undefined` contract — MOVED HERE FROM B5 (D-024, confirmed by the
  parent). B5 could not delete it in PR-1: the consumer of the sentinels is this file, so removing
  them earlier would have turned the strip into a silent no-op and reopened the leak
  `buildLaneEnv`'s own comment at `:486-514` warns about. The deletion lands with the migration of
  its consumer, which is here;
  `.../helpers/sdk-model-service.ts` (`:1433-1440`, and remove `NATIVE_CLAUDE_AUTH_ENV` — **doc
  comment `:101-109`, const `:110-117`; corrected from `:105-117`**, R-L — which B6 made dead).
- **Read**: all three regions plus `sdk-query-options-builder.ts:1396-1398` (the interactive
  precedence rule), `sdk-query-runner.service.ts:703-828`, `claude-certified-launch.ts:426-446`.
- **Contract**: **`composeChildEnv(stripProviderEnv(process.env), resolved)`** on every non-named
  branch — **corrected (R-A / BD-1):** revision 1 said `composeChildEnv(hostEnvAllowlist(), …)`,
  which would have stripped the user's entire non-provider environment from the chat child **and
  everything the Claude CLI spawns from it**: the Bash tool's `git`/`gh`/`aws`/`npm` credentials,
  user stdio MCP servers and their `${VAR}` expansion, `CLAUDE_CONFIG_DIR`, the Bedrock/Vertex set,
  the `CLAUDE_CODE_*` tuning keys, and `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` which this very file
  reads from the host env at `:2022`. See `## Two env models`.
  - **The named branch at `:2004-2012` is untouched.**
  - `clearLeakedProviderIdentity` (`sdk-query-runner.service.ts:160-171`) and
    `PROVIDER_IDENTITY_ENV_KEYS` (`:140-144`) are deleted — *only* valid because the **strip base**
    landed in B2. The replacement is strictly stronger: a conditional 3-key blanker becomes an
    unconditional 15-plus-identity-key strip. This is the hard ordering constraint in
    `parity-inventory.md` user impact 5, not a judgement call.
  - **Rule 1 vs a one-shot override**: a one-shot `authEnvOverride`
    (`sdk-query-runner.service.ts:710-714`) arriving on a certified named scope raises an explicit
    error here rather than being silently applied — see `## Precedence rules` rule 1 (R-F).
- **Depends on**: B2, B4, B5, B6. **Hard ordering**: shipping this before B6 would leave a window
  where the globals are still written but no longer stripped.
  **Dependency note corrected (R-D / SC-1)**: B11 calls `resolve(scope)` on the chat path while
  configuration still runs through the singleton `AuthManager` — **that is intended and safe only
  because of B6's compatibility carrier**, which keeps `getAuthEnv()` returning what it returns
  today. B11 does **not** require B14, and it must not try to read a per-scope carrier that does not
  exist yet. Proxy starting stays with the configure path (B5's `ensureProxy()`), so `resolve()` on
  this hot path performs no I/O beyond secret storage.
- **Verify**: `npm run verify -- --related -p @ptah-extension/agent-sdk` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/auth-providers,@ptah-extension/rpc-handlers`.
- **Accept**:
  1. the chat child's env contains no `AUTH_ENV_KEYS` member the resolver did not set —
     the direct regression for §3.5 (stale `_SUPPORTED_CAPABILITIES` silently disabling features).
  2. **`provider-auth-resolver.ts` contains no `process.env` reference at all** (D-024, parent).
     Inherited from B5's criterion 2 and **strengthened from "no write"**: `:517` is a *read*,
     which is precisely how the false "zero references" claim survived into revision 1. Assert it
     the way `provider-env-resolver.spec.ts` already does for the new module — read the module
     source, strip comments, match `/process\s*\.\s*env/` — and additionally assert that
     `buildLaneEnv` is gone rather than merely unused.
  3. no caller anywhere still relies on a present-`undefined` key to blank a variable.
  4b. **Route `sakana` and any other proxy-required API-key provider through its binding**
     (D-044, CodeRabbit on #1721). `resolveStrategy` returns `api-key` for it, so both the legacy
     resolver and PR-1's reproduce a direct `https://api.sakana.ai/v1` + stored key — an upstream
     that speaks OpenAI Chat Completions, not the Anthropic Messages protocol its translation
     proxy accepts. The binding lives in **`ProviderProxyPool`** (`provider-proxy-pool.ts:505-512`,
     key-bound through `createSakanaProxyForKey`), not `CuratorProxyManager`, so the resolver needs
     a second binding source or a merged one. Pre-existing, hence not PR-1's; whoever migrates the
     lane spawn paths owns it, and must decide whether a user-defined `lane: 'openai'` entry has
     the same gap.
  4. **`ProviderEnvResolver.invalidate()` is wired before any production path resolves** (D-036,
     from the PR-1 logic review). The cache is per scope and nothing calls `invalidate()` today;
     the `chat-session` key is `sessionId:workspacePath` and carries **no provider component**, so
     a credential change, a base-URL change, a tier remap or a provider switch would be served a
     stale env. Harmless only while no production path resolves — which stops being true here.
     Wire it to credential writes/removals and tier changes, and assert each. **Narrowed by
     D-042**: the cache key now carries the provider id and proxy-backed resolutions are not
     cached, so a provider switch and a disposed proxy no longer need an explicit invalidation.
  5. **The ambient identity/tier exclusion survives the migration** (D-033). `composeChildEnv`
     withholds the `PROVIDER_IDENTITY_ENV_VARS` group from step 2 whenever a resolution declares
     any of them, and withholds the tier keys whenever a provider is resolved. This is what makes
     the strip base "strictly stronger" than `clearLeakedProviderIdentity`; deleting that helper
     without this rule in place would send a user's shell `ANTHROPIC_API_KEY` to a resolved
     third-party endpoint. Assert the Z.ai and ollama-cloud cases on the real chat/one-shot path.
  6. **~~The chat-scope reader lands in one commit~~ — SUPERSEDED by criterion 7's decision
     (D-049). There is no reader.** `chat-session` carries `providerId`, so the whole
     `ChatScopeProviderReader` indirection is **deleted**, not implemented: the token, the
     interface, its registration, the constructor parameter and the `@inject` all go away, and
     `providerIdOf` reads `scope.providerId` like every other kind. D-037's single-commit
     constraint dissolves with it — there is no token to register and no `@inject` for di-lint to
     police, which removes the hardest sequencing constraint B11 had. What survives from this
     criterion is the **substantive** requirement it protected: the provider for a chat scope must
     come from the chat session's declared provider, resolved at the call site that builds the
     scope, and **never** from `ProviderModelsService.resolveActiveProviderId()`, which answers
     from the global active-auth state this task exists to stop depending on. Assert that: the
     chat path builds its scope from the session's declared provider, and a workspace with no
     declared provider is refused at scope construction rather than resolved against a guess.
  7. **DECIDED — `chat-session` carries `providerId`** (D-049, orchestrator decision of
     2026-12-08; the user may overturn it). Every `AuthScope` kind now names its provider, so:
     - `AuthScope`'s `chat-session` variant gains `providerId`, which puts **`AuthScope` itself and
       `authScopeCacheKey` into B11's write set** (`libs/backend/agent-sdk`), alongside the PR-1
       declarations of `CHAT_SCOPE_PROVIDER_READER` and `ChatScopeProviderReader` that B11 deletes.
     - the cache key becomes **self-invalidating** on a provider switch by construction. D-042's
       defensive `` `${authScopeCacheKey(scope)}:${providerId}` `` suffix in
       `ProviderEnvResolver.resolve` becomes redundant for this kind; keep or drop it as an
       implementation detail, but if it is dropped, the test D-042 added must keep passing through
       the scope's own `providerId` instead of being deleted.
     - `providerIdOf` loses its `chat-session` special case entirely and becomes total over the
       union, which is what makes the exhaustiveness proof meaningful.
     - the two tests PR-1 removed are **not** restored as written — they tested the reader. Replace
       them with scope-level equivalents per criterion 6.

     Rationale, recorded because it reverses a Gate-2 shape: the reader existed only to recover
     information the call site already had, and it bought that recovery with a DI token, a
     registration, an `@inject`, a cache-staleness window and an asymmetry in the `AuthScope`
     union. It is an internal type-shape choice with no user-visible capability change, which is
     why it was not user-reserved.
  8. **Narrow `ambientNamesWithheld`'s tier rule** (D-057, added 2026-12-08 in answer to the
     parent's question about whether B11 closes D-055 for chat). Today the rule is all-or-nothing:
     the early return at `compose-child-env.ts:84` is the only escape, so **any** non-empty
     resolution reaches the tier loop at `:99` and withholds every `ALL_TIER_ENV_KEYS` name. That
     closes the cross-provider case but breaks the settled half of D-055, because a direct-Anthropic
     resolution declares `ANTHROPIC_API_KEY` and **no tier values at all** — deliberately, since
     `buildTierEnvDefaults` returns `{}` for it (`sdk-model-service.ts:229-232`) to avoid pinning
     the CLI to Ptah's hardcoded defaults. So moving chat onto `composeChildEnv` unchanged would
     silently stop honouring the user's own tier exports on direct Anthropic.
     - **New rule**: withhold the tier names only when the resolution declares **at least one**
       tier name. A provider that declares any tier mapping owns the whole mapping, so a partial
       declaration cannot be completed from another provider's exports (TASK_2026_180 R7); a
       provider that declares none expresses no opinion, so the user's own exports stand.
     - Withholding is only load-bearing for the tiers a resolution does **not** declare: step 3
       already overwrites the ones it does.
     - **Accept**: with a resolution that declares a tier value, an ambient
       `ANTHROPIC_DEFAULT_HAIKU_MODEL` does not reach the chat child even when the resolution names
       only the Sonnet tier; with a direct-Anthropic resolution (credential, no tier values), the
       same ambient value **does** reach it. Both cases asserted, since each is the other's
       regression.
     - The same rule governs lanes once **B12** threads real resolutions into them. B9's lane
       resolution is empty, so lanes are unaffected until then.

### B12 — `secureMcpServersDelivery` stops being able to widen an env

- **Write**: `libs/backend/agent-sdk/src/lib/helpers/mcp-servers-delivery.ts` (`:155`, `:187`), and
  its three call sites' argument lists (`sdk-query-runner.service.ts:366`, `:576`, `:818`;
  `claude-sdk-lane-options.ts:300`).
- **Read**: `mcp-servers-delivery.ts:140-200`; the four call sites.
- **Contract**: the env becomes a **required** parameter. `options.env ?? process.env` is deleted.
  The `envLocked` throw at `:151-153` is kept.
- **Depends on**: B11 (so every call site already has an env to pass). **Ships in PR-3** —
  **moved from PR-2 (R-H / SC-5)**: B12 depends on B11, and B11 is in PR-3, so PR-2 containing B12
  could not build. This was a hole in revision 1's grouping, not a preference.
- **Verify**: `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/cli-agent-runtime`
  then `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/cli-agent-runtime`.
- **Accept**: omitting the env is a compile error; no call path can acquire a host-env copy as a
  side effect of MCP header handling.
- **Added criterion (D-055, from PR-2's review round)**: a user's **own** shell
  `ANTHROPIC_DEFAULT_*_MODEL` export must not describe another provider's catalogue in a chat
  session. PR-2 removed `clearAllTierEnvVars`'s global `delete`, and that delete was what wiped the
  user's tier exports on every provider switch, so the chat child
  (`sdk-query-options-builder.ts:2014`) now carries them wherever `authEnv` names no value for a
  tier. The lane paths are already immune — `ambientNamesWithheld` withholds every tier name once a
  resolution names a provider — and composing the chat child the same way is what closes it here.
  **Scope of the criterion, after D-055 was split (2026-12-08):** a user's own tier export keeps
  applying to a provider that declares **no** tier values, so no removal is scheduled; what B12 must
  close is the cross-provider half — a tier value must describe the provider the scope resolved to
  and never another one. **This criterion is not satisfiable without B11's D-057 change**: as
  `ambientNamesWithheld` stands, withholding is all-or-nothing on "the resolution declares
  anything", which closes the cross-provider case by also breaking the settled one.

> [!NOTE]
> **A running Ptah host exports `PTAH_MCP_HEADER_*` into its own `process.env`** (D-032). Found
> while diagnosing D-029: `sdk-query-runner.mcp-delivery.spec.ts` expects exactly one
> `PTAH_MCP_HEADER_*` entry in `options.env`, and on a developer machine running Ptah it sees two,
> because `options.env` starts from `process.env` and the live host has already set
> `PTAH_MCP_HEADER_0`. So a chat or lane child **inherits the parent host's MCP bearer headers**.
> This is the same bug class as #1715 — ambient env reaching a child — but `PTAH_MCP_HEADER_*` is
> not a provider name, so **no strip-set batch fixes it**: B11's strip would leave it untouched.
> B12 owns it, because making the env a required parameter is what removes the implicit
> `?? process.env` that carries it. B12 must therefore also assert that a child env contains only
> the MCP header variables its own call site passed, not the host's.

### B13 — One resolver for the workspace/background paths — **NOT APPROVED. UNSCHEDULED.**

> [!CAUTION]
> **Gate 2 decision (D-015): removal #3 is REFUSED. `WorkspaceLlmResolver`'s ambient degradation
> stays exactly as it is today, and B13 is UNSCHEDULED.**
>
> Background work (cron jobs, commit-message generation, setup/analysis) whose own provider cannot
> be resolved **continues to run on whatever provider the chat session is using**, as it does now
> (`workspace-llm-resolver.ts:329-339`). It must **not** be changed to refuse.
>
> **No PR in this plan implements B13.** It is kept below only so the analysis is not lost if the
> user revisits it. **Precedence rule 6 therefore keeps its current behaviour** — see
> `## Precedence rules`, where rule 6 is marked accordingly. An implementer who "tidies" this into
> a refusal is reverting a user decision.
>
> Consequence to accept: the two coexisting answers to "which keys are the chat provider's identity"
> (research E.6) **remain** coexisting, and `freezeAuth`'s present-`undefined` behaviour stays
> UNCONFIRMED rather than becoming moot. That is a known, accepted piece of residual debt, recorded
> in `## Risks and rollback`.

The original (now unscheduled) analysis follows.

- **Write**: `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts` (`:329-344`);
  `.../auth/workspace-provider-profile-resolver.ts` (`:186-192`, `:101`);
  `.../auth/background-target-resolver.ts` (`:37`, `:100-108`, `:162-198`, `:216`, `:227-267`).
- **Read**: those regions; `job-runner.ts:460-521`;
  `commit-message-generator.service.ts:111-198`; `agentic-analysis.service.ts:218-250`;
  `background-model-router.ts:65-124`.
- **Contract**: the second snapshot mechanism is retired in favour of `ProviderEnvResolver`
  (research E.6: two coexisting answers to "which keys are the chat provider's identity").
  `workspace-llm-resolver.ts:329-339`'s ambient degradation becomes precedence rule 6 — **refuse
  with a named reason**. `freezeAuth`'s UNCONFIRMED present-`undefined` behaviour becomes moot.
- **Depends on**: B5, B11. **Gated on the user approving `parity-inventory.md` user impact 6.**
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk`.
- **Accept**: an unresolvable background target refuses with a reason string instead of running; the
  skill-synthesis stall behaviour (`lane-resolver.service.ts:21-30`) is unchanged.

### B14a–B14e — Retire the singleton: scope the carrier (**split by library in revision 2, R-J**)

> [!IMPORTANT]
> **Blocking precondition for relocating the ambient capture (D-036, from the PR-1 logic
> review).** PR-1 added `AmbientEnvSeed` with its own `forgotten` set, but
> `AMBIENT_CREDENTIAL_INVALIDATOR` still aliases `AuthManager` (`register.ts`), which is
> deliberate (parity row I.18) and safe **only because nothing consumes `AMBIENT_ENV_SEED` yet**.
>
> The moment any path composes a child env from the seed, a credential the user **deleted** can be
> restored at step 2, because the removal went to `AuthManager`'s capture and not to the seed's.
>
> So the sub-batch that first makes the seed load-bearing **must**, in the same PR:
> 1. re-point the `useToken` alias at `AMBIENT_ENV_SEED` (one line — the seed already
>    `implements AmbientCredentialInvalidatorPort`, so the compiler checks it); and
> 2. assert end-to-end that after `auth:deleteStoredKey` / `llm:removeApiKey` the removed
>    credential appears in **no** composed child env; and
> 3. keep `ANTHROPIC_BASE_URL` unforgettable — it is routing, not a credential, and an ordinary
>    refresh must keep the whole snapshot (#1719's narrow parameter type no longer enforces this
>    over the widened key space; the seed's runtime guard does).

> **Split in revision 2 (R-J / SC-7).** Revision 1 had B14 as one batch touching `auth-manager.ts`,
> the port, two DI token files, the Electron DI composition and `expected-resolvable.ts`, across a
> claimed **44 non-spec files** — while **R5 records that `ptah_get_dependents` never finished
> building** (`status: "building"` three times, 9,682 files discovered). So the blast radius was
> **unmeasured** and the batch was unsizable. Splitting by library makes each sub-batch's write set
> enumerable and lets a regression bisect to one library instead of five.
>
> **HARD PRECONDITION, unchanged and not discharged by this split**: run
> `ptah_get_dependents` on `libs/shared/src/lib/types/auth-env.types.ts` **before sizing B14b–B14e**
> and reconcile the result against the grep counts in R5. The split below is derived from the R5
> grep (a count, not a graph) and **the per-sub-batch file lists are therefore `Assumption`-grade
> until that graph run confirms them.** This revision did **not** run the tool.

**B14a — the port and the shared type** (`@ptah-extension/agent-sdk`, `@ptah-extension/shared`)
- **Write**: `libs/backend/agent-sdk/src/lib/auth-env.port.ts` (remove `getAuthEnv` `:29`; the
  surface becomes `IProviderEnvResolver.resolve(scope)` added in B5);
  `libs/shared/src/lib/types/auth-env.types.ts` (doc only — `AuthEnv` itself survives, its JSDoc is
  load-bearing; R6).
- **Read**: `auth-env.port.ts:28-49`; `sdk-agent-adapter.ts:576-588` (the hexagonal rule).
- **Depends on**: B5, B11.
- **Verify**: `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/shared` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/shared`.
- **Accept**: no `IAuthEnvProvider.getAuthEnv` declaration remains; `agent-sdk` imports no concrete
  resolver.

**B14b — `AuthManager` itself** (`@ptah-extension/auth-providers`)
- **Write**: `libs/backend/auth-providers/src/lib/auth/auth-manager.ts` — delete `AUTH_ENV_VARS`
  (`:65-69`) and `clearAllAuthEnvVars` (`:404-409`, **O-2 removal 1 — APPROVED by the user,
  D-015**); `getAuthEnv`
  (`:131-134`) → the resolver port; `configuredAuth` (`:87`) → a scope-keyed cache;
  `getConfiguredAuth` (`:243-245`) takes a scope; `envSnapshot` (`:265-269`, handed off at `:311`)
  per **O-1c**; `logEnvSummary` (`:414-419`) left for B15;
  `libs/backend/auth-providers/src/lib/auth/auth-strategy.types.ts` — **remove
  `AuthConfigureContext.authEnv` (`:59`) here, and only here.**
- **Contract**: **this is the batch that removes B6's compatibility carrier** (R-D). The temporary
  `this.authEnv` write B6 introduced, and the `authEnv` context field, die together once every
  consumer reads the resolver. No process-wide provider state remains. Serialization of configures
  (`:187-188`, `:204-214`) **may stay**; the **single slot may not**.
  **O-1c's hard constraint, restated**: #1719's capture-once is sound *only because* Ptah no longer
  writes these variables globally. Relocating the seed must not reintroduce a write, even
  temporarily.
- **Depends on**: B14a, B6, B8.
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk`.
- **Accept**: `getConfiguredAuth` for scope A is unaffected by a configure for scope B.

**B14c — the DI tokens** (`@ptah-extension/auth-providers-tokens`, `@ptah-extension/auth-providers`)
- **Write**: `libs/backend/auth-providers-tokens/src/lib/tokens.ts` (retire `SDK_AUTH_ENV`, `:3`);
  `libs/backend/auth-providers/src/lib/di/register.ts` (`:73`, its binding);
  `libs/backend/auth-providers/src/lib/di/tokens.ts` (the `SDK_PROVIDER_ENV_RESOLVER` token B5
  added stays; only the retired one goes).
- **Contract**: `SDK_AUTH_ENV` is the DI registration of the mutable singleton. **It must not
  survive**, or the singleton survives with it (R6).
- **Depends on**: B14b.
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk`.
- **Accept**: no `SDK_AUTH_ENV` identifier remains outside history.

**B14d — the Electron composition root** (`ptah-electron`)
- **Write**: `apps/ptah-electron/src/di/*` (the phase that currently registers `AuthManager`) +
  `apps/ptah-electron/src/di/expected-resolvable.ts`.
- **Contract**: per the repository rule, a new service registers in the matching phase and
  `expected-resolvable.ts` is updated so `container.smoke.spec.ts` keeps passing.
  **`Assumption` (carried from revision 1, undischarged)**: the resolver belongs in the same phase
  that currently registers `AuthManager`. **The implementer must confirm by reading the phase files
  before editing — this plan has not opened them.** Also `Assumption`: `ptah-electron` is the
  correct Nx project name for `apps/ptah-electron`; the review flagged that it did not verify this
  against `apps/ptah-electron/package.json` and **neither did this revision**. Confirm before
  running the verify line.
- **Depends on**: B14c.
- **Verify**: `npm run verify -- --related -p ptah-electron` then
  `npm run verify -- -t lint,typecheck -p ptah-electron,@ptah-extension/auth-providers`.
- **Accept**: `container.smoke.spec.ts` passes with the updated `expected-resolvable.ts`.

**B14e — the consumer tail** (the remaining libraries)
- **Write**: the non-spec `AuthEnv`/`getAuthEnv` consumers outside B14a–d. From R5's grep (**a
  count, not a graph** — this list is `Assumption`-grade until `ptah_get_dependents` runs):
  `@ptah-extension/rpc-handlers` (6 files), `@ptah-extension/cli-agent-runtime` (3),
  `@ptah-extension/skill-synthesis` (5), `@ptah-extension/output-styles` (2),
  `@ptah-extension/gateway-chat-bridge` (1), and the residue of `@ptah-extension/agent-sdk`'s 15
  beyond B14a's port file.
- **Read**: `sdk-agent-adapter.ts:341-416` (`usesProvider`), `:565-600`, `:663-702`, `:746-747`.
- **Contract**: `usesProvider` (`sdk-agent-adapter.ts:407-416`) **keeps its behaviour** — it already
  reasons about *a* provider rather than the global env.
  **Verified and reassuring, unchanged**: `@ptah-extension/cli-engine` and
  `@ptah-extension/platform-cli` contain **zero** references to `AuthEnv` or the Anthropic routing
  vars, so the benchmark libraries CLAUDE.md protects are outside this tail and need a typecheck
  only.
- **Depends on**: B14a (the port), and may run in parallel with B14c/B14d **only if** the graph run
  shows no file overlap. Checks must serialize per project.
- **Verify**: `npm run verify -- --related -p @ptah-extension/rpc-handlers,@ptah-extension/cli-agent-runtime,@ptah-extension/skill-synthesis`
  then `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/cli-agent-runtime,@ptah-extension/skill-synthesis,@ptah-extension/output-styles,@ptah-extension/gateway-chat-bridge,@ptah-extension/platform-cli,@ptah-extension/cli-engine`.
- **Accept (the task's headline criterion, owned by this sub-batch as the last one to land)**: **two
  sessions on two providers both resolve correctly and concurrently.** Today impossible by
  construction (`auth-manager.ts:87`, `:80`, `:204-214`).

### B15 — Redaction and diagnostics

- **Write**: `libs/backend/auth-providers/src/lib/auth/auth-manager.ts` (`logEnvSummary` only — **a
  second pass over one file B14b already touched; serialize with B14b, do not run them in
  parallel**); `libs/backend/agent-sdk/src/lib/permission/permission-description.ts:145-170`;
  `apps/ptah-electron/src/services/diagnostics/log-redaction.ts:7-34`.
- **Read**: those regions; `plan-credential.source.ts:38-65` (the `PlanSecret` wrapper whose
  `toJSON`/`toString` return `[redacted]` — the pattern to reuse).
- **Contract**: one `redactResolvedEnv(resolved)` used by every diagnostic. It reports **presence
  booleans for every key in the strip set** (today `logEnvSummary` covers 3; **widened from "all 15"
  after D-017**, since the seed and strip set now span the registry-derived key space) and the base
  URL **host only**. Routing identity — `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
  `GROK_HOME`, `KIMI_CODE_HOME` — is covered, which the heuristic name-based redactor at
  `permission-description.ts:158-163` currently misses (research F-11).
- **Contract — coverage is every path, including the worker spawn-error path (R4)**: the redactor
  must be applied on **every** logger, telemetry and diagnostic path that can see a
  `ResolvedProviderEnv` or a composed child env — explicitly including the **off-thread worker
  spawn-error path** (`off-thread-process-spawner-source.ts`, where the env crosses the worker
  message boundary at `:313` and a spawn failure can serialise it into an error payload). R4 named
  this because an error path is the one place a redactor is routinely forgotten.
- **Contract — the ambient diagnostic (D-016)**: implement the **non-removing** visible diagnostic
  the user authorised. When step 2 of the composition restores an ambient `ANTHROPIC_BASE_URL` into
  a lane or chat child, emit a redacted, visible message naming the variable, the scope and that
  the value came from the user's shell. **It never removes or rewrites the value** — it exists so
  that the accepted O-7 behaviour (a user's ambient gateway can carry OAuth traffic, see
  `## Two env models`) is observable rather than silent. Base URL is reported **host only**, as
  above.
- **Depends on**: B14b (not the whole B14 split — only the `auth-manager.ts` sub-batch it shares a
  file with). The **ambient diagnostic** half additionally needs B9's call site, so if PR-3 slips,
  that half may ship with PR-2 — it is additive and removes nothing.
- **Verify**: `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk`
  then `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/agent-sdk,ptah-electron`.
- **Accept**:
  1. A property test over a resolved env containing a sentinel credential finds the sentinel in
     **no** diagnostic output path — **including a simulated worker spawn failure** (R4).
  2. The ambient diagnostic fires for a seed-sourced `ANTHROPIC_BASE_URL` reaching a lane, reports
     the **host only**, and the composed child env **still contains the full value** — i.e. the
     diagnostic is proven non-removing, which is what the user authorised.

### B16 — `CURSOR_API_KEY` precedence — **NOT APPROVED. UNSCHEDULED.**

> [!CAUTION]
> **Gate 2 decision (D-015): removal #4 is REFUSED. `CURSOR_API_KEY` keeps SHELL-FIRST precedence,
> and B16 is UNSCHEDULED.**
>
> A user with both a shell-exported `CURSOR_API_KEY` and a different key stored in Ptah continues to
> get the **shell** one (`cursor-cli.adapter.ts:253-268`). **No PR in this plan changes this.**
> Cursor therefore stays the one provider where the environment beats the stored credential — a
> deliberate, user-chosen inconsistency, not an oversight. Kept below only so the analysis survives
> if the user revisits it.
>
> Note this does **not** conflict with the strip model: `CURSOR_API_KEY` is a registry provider
> name, so it is in the strip set and is restored from the ambient seed at step 2 like any other
> user-owned key (D-016/D-017) — which is exactly what preserves the shell-first behaviour the user
> chose to keep.

The original (now unscheduled) analysis follows.

- **Write**: `libs/backend/cli-agent-runtime/.../cli-adapters/cursor-cli.adapter.ts` (`:247`,
  `:253-268`); `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1862-1876`.
- **Contract**: secret store first, ambient second — matching every other provider.
- **Depends on**: nothing. **REFUSED by the user at Gate 2 (D-015); do not implement.**
- **Verify**: `npm run verify -- --related -p @ptah-extension/cli-agent-runtime,@ptah-extension/rpc-handlers`
  then `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime,@ptah-extension/rpc-handlers`.
- **Accept**: a stored key wins over an exported one; the UI's `envSet`/`stored` report matches.

### B17 — `OAuthProxyStrategy` teardown / scope-bound proxy lifecycle (**flagged, not scheduled**)

`sdk-agent-adapter.ts:584-588` records that the leaked proxy socket belongs to the
`OAuthProxyStrategy` singleton behind the `IAuthEnvProvider` port, "which exposes no proxy-teardown
call and must not grow one for this lib's benefit (hexagonal — `agent-sdk` gets ports only)", and
concludes "the fix is to never start one here, not to chase it afterwards". Making the proxy
lifecycle **scope-bound** rather than process-bound is that fix, and B5/B14 make it possible — but
it is a distinct port change with its own blast radius. **Flagged for a follow-up task rather than
silently widening this one.** Do not schedule it inside B14.

---

## Test strategy

One regression test per confirmed defect and per failure scenario. "Rewrite" means the spec keeps
its scenario and changes its assertion target; "delete" means the invariant it protects ceases to
exist.

### Per confirmed defect

| Defect | Spec file | Assertion |
| --- | --- | --- |
| §3.1 real key written to global env (hotfix sites) | `auth-providers/.../strategies/api-key.strategy.spec.ts` | Owned by the hotfix. We must not re-add `:811` (`ANTHROPIC_AUTH_TOKEN === 'env-zai-token'`) or `:1206`. |
| §3.1 at `configureProxyProvider:431-433` (**ours**) | `api-key.strategy.spec.ts` — **rewrite** `:709`, `:812`, `:887`, `:1179` | After a proxy-provider configure, `process.env['ANTHROPIC_BASE_URL']` and `['ANTHROPIC_AUTH_TOKEN']` are `undefined`, and the resolved env carries the proxy URL + placeholder. |
| §3.1 variant: real ollama.com key to global env | `local-native.strategy.spec.ts` — **rewrite** `:221`, `:283` | After `configureCloudDirect`, `process.env['ANTHROPIC_AUTH_TOKEN']` is `undefined`; `resolved.vars.ANTHROPIC_AUTH_TOKEN` is the key. |
| §3.1 variant: local proxy | `local-proxy.strategy.spec.ts` — **rewrite** `:150`, `:212` | Same shape. |
| §3.2 lanes inherit the full host env | **NEW**: `cli-agent-runtime/.../provider-session/lane-acp-spawn.env-scoping.spec.ts`; **NEW**: `.../cli-adapters/cli-adapter.utils.env-scoping.spec.ts` | With all four sentinel credentials in a fake host env, neither base builder emits any of them. Modelled on `stdio-server-host.spec.ts:193,211`, which already does exactly this with `sk-ant-sentinel` — the best existing template in the repo. |
| §3.2 the unused `remove` hook | existing `acp-spawn-env.spec.ts` | **Keep unchanged.** The hook is correct; we add no profile use. |
| §3.3 Anthropic key to a third party | hotfix's own spec | **Not ours.** |
| §3.4 never-cleared provider keys / false lane sign-in | `rpc-handlers/.../llm-rpc-app.handlers.spec.ts` — **rewrite** `:442`, `:494`, `:550` | `llm:setApiKey` leaves `process.env` untouched and the key is retrievable from secret storage. **NEW**: an opencode/pi lane built after `llm:setApiKey('openrouter', …)` does not report itself signed in. |
| §3.5 stale tier keys reach the chat child | **NEW**: `agent-sdk/.../sdk-query-options-builder.env-scoping.spec.ts` | With all 12 tier keys set in a fake host env and a resolver that sets none, the chat child's env contains **none** of them. This is the §3.5 regression. |
| §3.6 two policies for one vendor binary | **NEW**: `auth-providers/.../codex/codex-account-usage.env-scoping.spec.ts` | The probe env matches the A20 anchored regex and has at most 13 entries. **No assertion about the binary's behaviour** (UNCONFIRMED). |
| §3.7 `AUTH_ENV_VARS` false single source | **NEW** compile-time test in `@ptah-extension/shared` | The bidirectional `Exact<keyof AuthEnv, AuthEnvKey>` assertion (**`export`ed**, R-L), plus the **duplicate check** `new Set(AUTH_ENV_KEYS).size === 15`. ~~plus `ALL_TIER_ENV_KEYS ⊆ AUTH_ENV_KEYS`~~ — **corrected (R-L): dropped as vacuous**, since `ALL_TIER_ENV_KEYS` is already `ReadonlyArray<keyof AuthEnv>` at `sdk-model-service.ts:174`. |
| §3.7 `secureMcpServersDelivery` widening | **NEW**: `agent-sdk/.../mcp-servers-delivery.required-env.spec.ts` | A call without an env does not compile / throws; no path acquires a host-env copy. |
| §3.7 stale comments | n/a — comment fix in B6/B11 | `sdk-query-runner.service.spec.ts:1178` repeats the false `OAuthProxyStrategy` claim — **delete** with the function. |
| §3.7 `buildTierEnvDefaults` spread four times | **NEW**: a single shared-helper spec | `composeChildEnv` is the only caller; asserted structurally. |

### Per failure scenario

| Scenario | Spec file | Assertion |
| --- | --- | --- |
| 1 — stale routing after a provider switch | `auth-manager.spec.ts` — **rewrite** `:1118-1125` | After switching proxy-provider → Claude OAuth, a newly resolved env has no `ANTHROPIC_BASE_URL`, **and** `OPENROUTER_API_KEY`/`Z_AI_API_KEY` are irrelevant because nothing wrote them (B7). |
| 2 — **two sessions on different providers at once** | **NEW**: `auth-providers/.../auth/provider-env-resolver.concurrent-scopes.spec.ts` | Resolve scope A = Claude OAuth and scope B = OpenRouter concurrently; both are correct; neither mutates the other; the second configure does not tear down the first. **The task's headline test.** |
| 3 — a lane inheriting another provider's routing | the two **NEW** lane env-scoping specs above | Covered. |
| 4.1 — the reconfiguration window | **NEW**: `auth-manager.reconfigure-window.spec.ts` | A scope resolved **before** a reconfigure begins keeps its env byte-identical throughout the reconfigure, including across the two awaited I/O points (`auth-manager.ts:275`, `:308`). This makes the window unreachable whether or not any path sampled it (which stays UNCONFIRMED). |
| 4.2 — an in-flight session re-pointed mid-run | **NEW**: `sdk-agent-adapter.session-env-pinning.spec.ts` | A session's resolved env is captured at session start and is unaffected by a later workspace-change reconfigure. |
| 4.3 — what remains unexplained | **no test** | Honest gap. It needs the user's reproduction. Recorded in `## Risks and rollback`. |

### Specs that currently assert on global `process.env` (research-env-inventory §E)

42 spec files, 235 occurrences. Disposition:

**Rewrite** (the scenario survives, the target changes): `auth-manager.spec.ts:733-743`, `:756-763`,
`:868-873`, `:970-979`, `:1118-1125`; `api-key.strategy.spec.ts:709`, `:811`, `:812`, `:887`,
`:1179`, `:1206`; `local-native.strategy.spec.ts:221`, `:283`;
`local-proxy.strategy.spec.ts:150`, `:212`; `llm-rpc-app.handlers.spec.ts:442`, `:494`, `:550`;
`active-provider-resolver.spec.ts:185-207`; `workspace-llm-resolver.spec.ts:423-567`;
`workspace-provider-profile-resolver.spec.ts:740-746`, `:1583-1649`;
`keyless-api-key-auth-migration.spec.ts:33-79`; `sdk-query-runner.service.spec.ts:1182-1222`,
`:1338-1396`; `sdk-model-service.spec.ts:520-556`;
`sdk-query-options-builder.spec.ts:1238-1249`, `:2640-2648`, `:3241`, `:3301-3307`;
~~`cursor-cli.adapter.spec.ts` (16 `CURSOR_API_KEY` occurrences, B16)~~ and
~~`agent-rpc.handlers.set-config.spec.ts:979-1042` (B16)~~ — **both REMOVED from the rewrite list
(D-015 #4 refused, B16 unscheduled): these specs stay exactly as they are**;
**`provider-session/lane-acp-spawn.spec.ts:53-59` (NEW in revision 2 — R-L / Moderate)**. It
asserts the host env *passes through* via the `PTAH_LANE_ENV_SPEC: 'host'` fixture (`:54` set,
`:56` asserted through `toMatchObject`, `:58` deleted) and it was **missing from revision 1's
Rewrite list** even though B9 rewrites the function it tests. **`PTAH_LANE_ENV_SPEC` is RESOLVED,
no longer UNCONFIRMED**: re-verified in revision 2 as appearing in that one spec and in no source
file — it is purely that spec's fixture. Under the strip model the rewrite *narrows* the assertion
rather than inverting it: a non-provider fixture key still passes through, a seeded
`ANTHROPIC_AUTH_TOKEN` does not.
*Why rewrite:* each pins a real behaviour (the key is configured / the clean slate ran) through the
wrong carrier. The behaviour must keep its test.

**Delete**: `sdk-query-runner.service.spec.ts:1178` (repeats the stale `OAuthProxyStrategy` claim,
dies with `clearLeakedProviderIdentity`); `provider-auth-resolver.spec.ts`'s
`Object.prototype.hasOwnProperty` present-`undefined` assertions; `auth-manager.spec.ts`'s
`clearAllTierEnvVars` cases. *Why delete:* each protects an invariant the redesign abolishes rather
than relocates — a test for a mechanism that no longer exists is worse than no test.

**Keep unchanged** (they already assert the target behaviour and are the refactor's own
acceptance criteria): `api-key.strategy.spec.ts:442`, `:466`, `:480`, `:535`, `:655`, `:965`
(global `ANTHROPIC_API_KEY` stays undefined — the #1582 invariant we generalise);
`auth-rpc.handlers.spec.ts:1264`, `:1279`; `auth-manager.spec.ts:390-391`;
`ptah-cli-registry-anthropic-api.spec.ts:66`, `:86`;
`lane-runner.env-immutability.spec.ts:169`, `:172`;
`claude-certified-launch.process-env.spec.ts:48`;
`codex-app-server-process.spec.ts:944`, `:1012`;
**`stdio-server-host.spec.ts:193`, `:211`** — the sentinel-credential test every new env-scoping
spec should be modelled on.

**Setup/teardown-only mutators** (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `OPENAI_API_KEY`,
`GEMINI_API_KEY` save→set→restore in `harness-sync`, `codex-runtime`, `usage-source-registry`,
`jsonl-reader`, the e2e specs): **leave alone.** They mutate the global to build a fixture, not to
assert a production write, and none of those variables is in `AUTH_ENV_KEYS`.

---

## Risks and rollback

### Risks introduced or accepted by the Gate 2 decision (added after D-012..D-020)

**R-G1 — The seed is the only provenance signal, and reading live `process.env` instead would
silently reinstate the original bug. (HIGHEST-RISK LINE IN THE DESIGN.)** Step 2 of the composition
(D-016) restores provider values from the captured `AmbientEnvSeed`. If any implementer "simplifies"
that to `process.env`, every value Ptah wrote or left stale is re-admitted and the fix is undone —
with **all tests still green**, because the names and the shapes are identical. *Mitigation*: B2
acceptance criterion 9 and B4 criterion 2 assert the three provenance classes (resolved / seed /
neither) with a host value deliberately **absent** from the seed; `composeChildEnv` takes the seed
as a **required** parameter so the shortcut cannot compile; and the warning box in
`## Two env models` names this explicitly. *Rollback*: none needed — it is a one-module change, but
it must be caught in review, not in production.

**R-G2 — A reordered batch breaks the provenance reasoning, not just the leak.** Capture-once is
sound only because no batch writes a provider global; otherwise the seed itself could contain a
Ptah-written value and step 2 would launder it back in. *Mitigation*: B6/B7/B8 all ship in PR-2
alongside B9; re-verify after the #1719 rebase (R5, D-020), **including the new remove-key
invalidation path**, which is fresh surface for this constraint.

**R-G3 — Detection could lie if B9 shipped without B6/B7/B8.** `opencode-cli.adapter.ts:690` reads
live `process.env`, so a Ptah-written key would still read as "signed in" while the child correctly
no longer receives it. *Mitigation*: ordering — all four batches are in PR-2. Recorded as an
ordering constraint rather than an accident; see B9 acceptance criterion 3.

**R-G4 — ACCEPTED (not mitigated): a user's ambient gateway can carry Claude OAuth traffic.** Under
O-7 (D-015 #6) the user's own `ANTHROPIC_BASE_URL` reaches children, and the OAuth resolution
deliberately emits no canonical base URL to override it, since doing so would defeat the decision
the user just made. So OAuth traffic can traverse a user-exported gateway. **This is intended
behaviour**: the value is the user's own and Ptah never put it there. *Mitigation*: visibility only
— the non-removing diagnostic in B15. Flagged here so no future reviewer records it as a leak.

**R-G5 — ACCEPTED: residual debt from the refused removals.** B13 unscheduled means research E.6's
two coexisting answers to "which keys are the chat provider's identity" **remain**, and `freezeAuth`'s
present-`undefined` behaviour stays UNCONFIRMED instead of moot. B16 unscheduled means
`CURSOR_API_KEY` stays the one provider where the environment beats the stored credential. Both are
deliberate user choices (D-015), recorded so they are not re-proposed as defects.

**R-G6 — The registry-derived strip set widens with every new provider.** R1's derivation means
adding a provider to `provider-registry.ts` silently widens both the strip set and the seed. That is
the intent, but it makes the registry a security-relevant surface. *Mitigation*: B2 criteria 7 and 8
assert the registry ⊆ strip set **and** seed = strip set, so the two can never drift apart; a new
provider name cannot be stripped-but-not-restored (which would silently delete a user's key).

### Risks carried from revision 1

**R1 — A missing platform key breaks a spawn only at runtime.** The allowlist's failure mode is
silent in a unit test and fatal in Electron. *Mitigation*: `hostEnvAllowlist()` starts as the union
of the two largest existing allowlists (B2), never the intersection; B9 and B11 ship in separate PRs
so a regression bisects to one path. *Rollback*: `hostEnvAllowlist()` is one module — restoring a
key is a one-line change, not a revert.

> **Reduced in revision 2 (R-A).** This risk now applies only to the **allowlist** paths
> (`buildSafeEnv`'s lanes, B10's probe) — a small and already-allowlisted set. On the **ambient**
> paths it is replaced by R9 below, which is a materially smaller risk: a strip set can only break
> a spawn by *containing* a platform name, which B2's disjointness test (Accept 4) makes a test
> failure rather than a runtime failure. The mixed-case test (B2 Accept 6) covers the one way a
> correct name list can still drop `Path` on Windows.

**R9 — (NEW, revision 2) The strip set is too narrow, or too wide.**
Two opposite failure modes, both caught by tests rather than at runtime:
- *Too narrow* — a provider name is missing from `providerEnvStripSet()`, so a credential still
  reaches a child. *Mitigation*: membership is **derived** from `AUTH_ENV_KEYS` (B1, itself proved
  equal to `keyof AuthEnv`) ∪ the existing identity lists, never hand-listed, so a new `AuthEnv`
  field joins the strip set automatically. This is the same "derive, never list" precedent the
  repository already set at `sdk-model-service.ts:174-181`.
- *Too wide* — a platform or config-location name lands in the set and a child loses something it
  needs. *Mitigation*: B2 Accept 4 (disjointness with the allowlist) and Accept 5 (the named
  must-survive list, including `CLAUDE_CONFIG_DIR` and `GROK_HOME`).
*Carried residual*: the strip model deliberately leaves the user's **own** third-party keys flowing
to every ambient lane (see `## Two env models` → Residual exposure). That is today's behaviour, so
it is not a regression, but **B9 is not full lane isolation** and should not be described as such.
*Rollback*: one module, same as R1.

**R2 — Rebase/conflict risk on `api-key.strategy.ts`.** The hotfix edits `:594-597`, `:607-608` and
`:652-653`; our B6 edits `:431-433` and converts `configureProviderApiKey`/`configureDirectApiKey`
to return values — **the same methods, lines adjacent to the hotfix's**. A mechanical rebase will
produce plausible-looking conflicts in exactly the region where a wrong resolution re-introduces the
leak. *Mitigation*: B6 rebases onto the merged hotfix and **re-reads `:551-673` in full** before
editing; the "no global write survives any configure" acceptance test (B6) is what proves the
resolution, not the diff review.

**R3 — A user mid-session during the change.** This ships as an app update, so no session spans the
change *in one process*. What does change across a restart: ~~(a) a session resumed after the update
refuses where it previously rode the ambient auth (B13)~~ — **(a) no longer applies: removal #3 was
REFUSED at Gate 2 (D-015), B13 is UNSCHEDULED, and an unresolvable workspace profile keeps riding
the active provider exactly as today.** (b) a user whose shell exported a provider var is affected
as **O-1a (ii)** decides for *configuration* — an ambient value configures a third party only behind
an explicit opt-in — while their variable still **reaches** child envs unchanged (O-5/O-7 refused).
*Mitigation*: the only behaviour a user can notice across the update is a third-party provider that
was being configured from an ambient value and now needs its opt-in or a stored key; the message for
that case must name the provider and the fix, not just fail.

**R4 — The `OAuthProxyStrategy` teardown gap is not closed by this plan.**
`sdk-agent-adapter.ts:584-588` documents a proxy socket that leaks because `IAuthEnvProvider`
exposes no teardown and "must not grow one for this lib's benefit". B5/B14 make a scope-bound proxy
lifecycle *possible* but do not implement it (B17, flagged). **Carried risk**: per-scope resolution
could make it worse, by creating more scopes that each might start a proxy. *Mitigation*: B5 must
reuse the existing single-proxy-per-provider binding (`ApiKeyStrategy.allKnownProxies:267-281`,
`stopProxyIfRunning:291-306`) keyed by provider, **not** by scope, so the number of live proxies is
unchanged by this plan. The implementer must verify this before B5 merges.

**R5 — Blast radius of the port change is large and I could not measure it precisely.**
`ptah_get_dependents` on `libs/shared/src/lib/types/auth-env.types.ts` returned
`status: "building"` three times (9,682 files discovered) and never completed within this session,
so **I do not have a verified reverse-dependency list.** What I do have, from a symbol grep:
**213 references to `AuthEnv` across 44 non-spec files**, in `@ptah-extension/agent-sdk` (15 files),
`@ptah-extension/auth-providers` (8), `@ptah-extension/cli-agent-runtime` (3),
`@ptah-extension/rpc-handlers` (6), `@ptah-extension/skill-synthesis` (5),
`@ptah-extension/output-styles` (2), `@ptah-extension/gateway-chat-bridge` (1), plus the
`@ptah-extension/shared` declaration. *This is a grep count, not a graph*, so it may miss a
re-export path and it does not rank the files. **The implementer must re-run
`ptah_get_dependents` once the graph is built, before B14 starts.** Verified separately and
reassuringly: `@ptah-extension/cli-engine` and `@ptah-extension/platform-cli` contain **zero**
references to `AuthEnv` or the Anthropic routing vars, so the benchmark libraries CLAUDE.md
protects are outside the blast radius and need a typecheck only.

> **Partly mitigated in revision 2 (R-J / SC-7).** B14 is now split into **B14a–B14e** by library,
> so an unmeasured blast radius no longer sits inside one unsizable batch. **The measurement gap
> itself is NOT closed**: this revision did not run `ptah_get_dependents` either, so the
> per-sub-batch file lists in B14a–B14e are derived from the same grep and are
> **`Assumption`-grade**. Running the tool on
> `libs/shared/src/lib/types/auth-env.types.ts` remains a **hard precondition on sizing B14b–B14e**,
> and reconciling its output against the counts above is the first task of that work.

**R6 — `AuthEnv` is not removed, so a new consumer could still treat it as a bag of mutable
strings.** The type survives (its JSDoc is load-bearing) and only the *singleton* goes. *Mitigation*:
`ResolvedProviderEnv.vars` is the type every consumer should hold; the `SDK_AUTH_ENV` DI token is
deleted in B14 so there is no longer an injectable shared instance to acquire.

**R7 — The user's original complaint may not be fully explained.** Research §4.3 is explicit that
the settings route *does* reconfigure, so "switching does nothing" is not explained by a missing
trigger. The residual candidates this plan does fix: never-cleared keys (B7), the shared-singleton
races (B14), the ambient `WorkspaceLlmResolver` ride (B13). **If the user's symptom persists after
PR-3, this plan has not found their bug.** A reproduction remains the highest-value missing input.

**R8 — Six capability removals are gated on the user** (**corrected in revision 2**: four
pre-existing after D-011 — `envSnapshot` is `move`, not a removal — **plus two new**, the ambient
`ANTHROPIC_API_KEY` loss for opencode/pi at **O-5** and the ambient
`ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` loss for lane children at **O-7**; and **one
conditional** on **O-6**). If the
user declines B13 or B16, PR-3 still ships; those two paths keep their current behaviour and the
plan is internally consistent without them. They are deliberately the *last* batches for this
reason. If the user declines **O-5**, `ANTHROPIC_API_KEY` leaves `providerEnvStripSet()` for the
two `spawnCli` lanes only (B2/B9) and nothing else changes. If the user chooses **O-6 (ii)**, B7
loses its two adapter edits and shrinks back to a two-line deletion — the only batch whose scope
a decision can *reduce*.

**Rollback posture overall**: three PRs, each independently revertible. PR-1 is additive (reverting
it is free). PR-2 reverts to today's leak — undesirable but safe. PR-3 is the only one whose revert
is non-trivial, because it changes the port; that is the argument for it being last and alone.

---

## Out of scope

- **`claude-certified-launch.ts` and the certified named-Claude path.** It is already the correct
  pattern, and its 47-name list is digest-pinned (`:407-417`) with a launch-time re-check that
  throws `route-changed` (`:437-442`). Changing it would break every existing named route for no
  gain.
- **The MCP gateway stdio child (A21) and the Codex app-server lane (A20).** Already allowlist-closed
  and verified; modifying them adds risk and removes nothing.
- **Electron utility processes (A23, 7 factories) and the implicit-inherit utility spawns
  (A24, A26, A27).** These are `utilityProcess.fork` / `spawn` calls with no `env` argument, running
  Ptah's own workers or `where`/`git`-class tools. Once nothing writes a credential into the host env
  (B6, B7, B8), their inheritance carries nothing sensitive — so the fix is the batches above, not 10
  more call-site edits. A27 (a provider *login* command inheriting another provider's credentials) is
  the one with real current severity, and it is **cured by B6/B7 without being touched**.
- **`fix-path.ts:162,173`'s global `PATH` write (A39).** Not provider auth. Listed in the research
  only because it proves the parent env is a moving target.
- **`scripts/**`, `tools/**`, `apps/ptah-electron/scripts/**` and the e2e harnesses.** They repeat the
  full-spread pattern (research E.11) but ship to no user. Out of scope by the research's own scoping
  decision.
- **Remote (SSH) execution (A40).** Verified that no `SendEnv`/`SetEnv` is used, so no env crosses
  the wire. Nothing to scope.
- **The `OAuthProxyStrategy` proxy-socket teardown (B17).** Flagged, not scheduled. It needs its own
  port change and its own task; folding it into B14 would double that batch's blast radius.
- **The four duplicate redaction regex sets in `review-core`** (research F-6). Real duplication,
  unrelated to provider env scoping.
- **The four `CODEX_HOME` resolvers with inconsistent trimming** (research F-10). A real latent bug,
  separately reportable, not provider auth env.
- **Collapsing the agy/kimi usage allowlists into `hostEnvAllowlist()`.** They are already correct
  and deliberately exclude their own provider keys. A follow-up tidy, not a fix.

---

## Decisions

Decisions taken from evidence rather than escalated, per the decision ladder. All are reversible and
all are overturnable by the user at Gate 2.

| Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- |
| ~~**Allowlist, not spread-then-strip**~~ **SUPERSEDED in revision 2 (R-A) by: two models — strip for ambient paths, allowlist only where one exists today** | (a) allowlist base everywhere *(revision 1's choice)*; (b) keep spreading `process.env` and strip harder; **(c) allowlist where one exists, strip-by-explicit-denylist on the ambient paths** *(revision 2's choice)* | The revision-1 evidence stands and is kept: `sdk.mjs:171` makes a supplied `options.env` the child's complete env, so an allowlist is total rather than best-effort; `provider-auth-resolver.ts:491-514` documents four routine operations that silently break a present-`undefined` strip; all four already-correct paths in the tree are allowlists. **What it missed**: it sized the allowlist against *platform* keys only and never asked what a user's ambient env is *for*. The certified list omits `GH_TOKEN`, `SSH_AUTH_SOCK`, `CLAUDE_CONFIG_DIR` and the Bedrock/Vertex set **because a named route must carry nothing ambient** — the opposite of the ambient route's requirement. Three consumers depend on that env (A1/A3, opencode/pi, the ACP lanes). (c) keeps (a)'s totality where it is already proven and returns the ambient paths to the task's original direction. **(b) is still rejected**, and (c) is not (b): the strip **deletes** keys and returns a positive `Record<string, string>`, so none of the four break-modes at `:504-514` applies. | Yes — one module |
| **(NEW, revision 2) `resolve()` pure, `ensureProxy()` effectful, and the configure path owns proxy start** | (a) one `resolve()` that may start a proxy; (b) split pure resolve from effectful ensure | Revision 1 called `resolve()` "pure" while its own proxy-provider worked example had the strategy "start the translation proxy" — a socket and a lifecycle. Both cannot be true (SC-4). (b) also lets B11 call `resolve(scope)` on the chat hot path without I/O, and keeps R4's per-provider proxy binding (`ApiKeyStrategy.allKnownProxies:267-281`, `stopProxyIfRunning:291-306`) as the single place sockets are counted | Yes |
| **(NEW, revision 2) B14 is split by library into B14a–B14e** | (a) one batch; (b) split by library | R5 records that `ptah_get_dependents` never completed, so revision 1's single B14 had an **unmeasured** blast radius across five libraries, the port, two DI token files and the Electron composition root (SC-7). A batch that cannot be sized cannot be assigned. The split does not discharge the measurement — the graph run stays a hard precondition | Yes |
| **(NEW, revision 2) B12 → PR-3, B8 → PR-2** | (a) revision 1's grouping; (b) the corrected grouping | (a) was not buildable: PR-2 contained B12, whose own dependency note says "Depends on: B11", and B11 was in PR-3. (a) also claimed PR-2 "closes #1715" while B8's eight global tier writes stayed in PR-3 (SC-5) | Yes |
| **Keep the `AuthEnv` interface; add a proved-equal const tuple** | (a) derive the type from a tuple (`Partial<Record<K,string>>`); (b) keep both with a bidirectional type-equality assertion | (a) discards per-field JSDoc, and `auth-env.types.ts:25-33` is the only record that `_SUPPORTED_CAPABILITIES` is an SDK **allowlist** overriding its own detection — losing that invites the exact bug `provider-auth-resolver.ts:50-66` describes | Yes |
| **`ResolvedProviderEnv` is a frozen plain object, not a class** | (a) class with methods; (b) frozen plain object | It crosses a DI port **and** a worker-message boundary (`off-thread-process-spawner-source.ts:313`), where a prototype is lost | Yes |
| **Do not unify the certified Claude allowlist** | (a) one allowlist for everything; (b) leave certified alone | The certified list is digest-pinned (`claude-certified-launch.ts:407-417`) and re-checked at launch (`:437-442`); unifying trips `route-changed` for every existing named route | Yes |
| **Keep `AcpSpawnEnv.remove` / `mode:'replace'`; add no profile use** | (a) give it a policy; (b) delete it (research §6.5 suggests either); (c) keep the hook, use it nowhere | **reason corrected in revision 2 (R-A)**, decision unchanged. Revision 1 argued "with an allowlist base there is nothing left for a profile to remove"; under the strip model the lane child *does* retain the user's non-provider env, so that argument lapses. The surviving argument: `providerEnvStripSet()` removes every provider name from every lane base **unconditionally and globally**, so a per-profile `remove` list can only restate that guarantee more weakly — (a) is still the speculative abstraction the engineering rules forbid. (b) still deletes 6 correct tested lines for no gain | Yes |
| **Rename `CLI_CLEAN_ENV`, do not keep an alias** | (a) rename only; (b) rename + deprecated alias | An alias preserves the misleading name a reader stops at (research E.2, `cli-adapter.utils.ts:373-377`); the repository rule is "replace, do not accumulate" | Yes |
| **Reuse the per-provider proxy binding; do not key proxies by scope** | (a) one proxy per scope; (b) keep one per provider | (a) multiplies live sockets and worsens R4; `ApiKeyStrategy.allKnownProxies:267-281` and `stopProxyIfRunning:291-306` already key by provider | Yes |
| **Three staged PRs rather than one** | (a) one PR; (b) three | 44 non-spec files reference `AuthEnv`; one PR makes bisecting a regression across foundations, leak-closure and carrier-scoping impossible. Recommended to the user under O-3, not imposed | Yes |
