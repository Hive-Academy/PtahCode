# Plan revision 2 — disposition report

**Task**: TASK_2026_2428_322d · Issue **#1715** · **Revision 2** of `implementation-plan.md`
**Inputs folded in**: `implementation-plan-review.md` (independent cross-side review, verdict
REVISE), `review-fold-in-notes.md` (coordinator's verified notes), `implementation-plan-self-review.md`,
`decisions.md` (D-001..D-011).
**Scope of this pass**: documentation only. No source file was created, edited or deleted; no build,
test, lint, typecheck, `nx`, `npm run verify` or git command was run. Source was read **read-only**
to verify citations.

> [!NOTE]
> **Revision 2b — R-A consistency sweep (by the coordinating session, after the revision subagent
> returned).** The subagent applied R-A correctly where it counted — the `Target policy` column of
> the migration table (A1/A3/A4/A10/A11 all read **STRIP (R-A)** with the BD-1/BD-2 corrections) and
> the superseded decision row. But **ten downstream rationales still argued from "the allowlist
> base"**, the model R-A had just withdrawn for those very paths. That is the same drift that
> produced BD-1, so it was swept:
>
> - `## Key set and sanitization` carried the headline **"Sanitization is by allowlist, not by
>   strip — the single most consequential choice here"**, directly contradicting the corrected
>   migration table. Rewritten to the two-model framing, keeping every piece of the original
>   evidence and re-reading it honestly: `sdk.mjs:171` is **model-independent** (it argues the
>   supplied object must be *complete*, which both models satisfy — revision 1 mis-read it as an
>   argument *for* the allowlist), the `:491-514` break-modes indict **present-`undefined`**
>   specifically and `providerEnvStripSet()` is not that mechanism, and the four already-correct
>   allowlist paths are no evidence about the three paths whose purpose is to carry the user's env.
>   Added the one invariant B2 must prove: the allowlist and the strip set are **disjoint**.
> - **One substantive re-reasoning, not wording**: the `AcpSpawnEnv.remove` keep-but-unused decision
>   rested on "with an allowlist base there is nothing left for a profile to remove". That is
>   **false** under a strip base, because an ACP lane child now retains the user's whole non-provider
>   env. The decision is unchanged; its reason is now that `providerEnvStripSet()` removes every
>   provider name from every lane base **unconditionally and globally**, so a per-profile `remove`
>   list could only restate that guarantee more weakly. Fixed in all four places it appeared
>   (`implementation-plan.md` §Codebase evidence + §Decisions; `parity-inventory.md` row `:131` +
>   the divergence note).
> - Wording-level, conclusion unchanged: the proxy worked example, the antigravity and
>   copilot/grok/kimi lane examples, the `clearLeakedProviderIdentity` deletion rationale, and
>   `parity-inventory.md` rows `:136`, `:137` and user-impact note 1. The copilot/grok/kimi example
>   gained the point that the **strip** model is what keeps `GROK_HOME`/`KIMI_CODE_HOME` reachable.
>
> No count, decision, removal or open item changed in this sweep.

---

## 1. Finding-by-finding disposition

### Blocking defects

| Finding | Disposition | Reason (one line) |
| --- | --- | --- |
| **BD-1** — A1/A3 allowlist strips the user's ambient env from the Claude child and everything it spawns | **applied** | Central model reverted to **STRIP (denylist)** for all ambient paths (R-A); every BD-1 capability becomes `keep` with a parity row (I.1-I.3, I.12, I.14), so no user approval is needed. |
| **BD-2** — B9 breaks opencode and pi and creates a new false sign-in | **applied** | The strip model keeps the user's own third-party keys flowing, so detection (`opencode-cli.adapter.ts:690`, `pi-cli.adapter.ts:487`) stays consistent with the child env; B9 Accept 3 asserts the agreement over `opencode-cli.adapter.ts:121-131`. The one genuine loss, `ANTHROPIC_API_KEY`, became **O-5** + row I.5. |
| **BD-3** — deleting `llm-rpc-app.handlers.ts:423` removes the only Ptah-stored OpenRouter/Z.ai delivery path | **applied** | B7 rewritten to delete the global write **and** thread the stored key through `options.env` in both adapters; "accept the loss" recorded as **O-6** + row I.7; `parity-inventory.md` correction 5's "behaviour-preserving" wording corrected. |

### Serious concerns

| Finding | Disposition | Reason |
| --- | --- | --- |
| **SC-1** — tree not green after B6/B8/B11 | **applied** | `AuthManager` singleton kept as an explicit compatibility carrier through B11; B6 returns **and** writes it; `auth-manager.ts:308-313` added to B6's write set; B14b is the only batch that removes the carrier; B8's and B11's dependency notes corrected; B6's "verified safe to ship before B11" claim corrected (its global-write reasoning retained, its omission named). |
| **SC-2** — precedence rule 5 pre-decides O-1a | **applied** | Rule 5 rewritten to "participates per O-1a — **UNDECIDED**"; the "Anthropic-compatible direct (no proxy)" worked example now shows **both** branches; B5 must keep all three O-1a options expressible by configuration. |
| **SC-3** — the 6 rules do not decide several real inputs | **applied** | New per-scope-kind "declared provider" table (and the finding that `chat-session` must gain `workspacePath`, `lane` must gain `providerId` — a real `AuthScope` gap); new worked examples for ambient Claude CLI login and rules 2, 4, 6; the rules 3/4/5 triple match resolved in order; rule 1 vs the one-shot `authEnvOverride` (`sdk-query-runner.service.ts:710-714`) resolved as an explicit error. |
| **SC-4** — "zero `process.env`" false; proxy start unaccounted for | **applied** | Corrected in all three places (`## Codebase evidence`, B5's contract, `parity-inventory.md` §G) with the verified `:517` read; `:517` added to B5's write set; B5 acceptance strengthened to "no `process.env` **reference** at all"; `resolve()` (pure) split from `ensureProxy()` (effectful); proxy-start owner named as the **configure path**; R4's per-provider binding mitigation assigned to **B5**. |
| **SC-5** — PR grouping not self-contained | **applied** | B12 → PR-3, B8 → PR-2; what PR-2 closes restated precisely (it closes the "writes keys globally" half and the CLI-lane half; **#1715 is fully closed only at the end of PR-3**); B10's list gains the proxy/cert names. |
| **SC-6** — Windows case handling unspecified | **applied** | Both artifacts specified case-insensitive, emitting **original** casing; B2 Accept 6 is the mixed-case test (`Path` must survive); `buildAcpSpawnEnv`'s real path located and corrected to `libs/backend/acp-runtime/src/lib/acp-spawn-env.ts` (fold `:25-26`); noted that `codex-app-server-process.ts:263` emits **upper-cased** names and must not be copied for ambient paths. |
| **SC-7** — B14 too large | **applied** | Split by library into **B14a–B14e** with a file list each; `ptah_get_dependents` on `libs/shared/src/lib/types/auth-env.types.ts` kept as a **hard precondition on sizing**, and the sub-batch lists marked `Assumption`-grade until it runs. The tool was **not** run by this pass. |

### Moderate / minor

| Finding | Disposition | Reason |
| --- | --- | --- |
| `_authEnvKeysAreExhaustive` is an unused local | **applied** | `export`ed (named `authEnvKeysAreExhaustive`), with a comment recording that as a bare local it fails `noUnusedLocals` and would break the build it protects. |
| `ALL_TIER_ENV_KEYS ⊆ AUTH_ENV_KEYS` assertion is vacuous | **applied** | Dropped from `## Key set and sanitization`, from B1's acceptance and from the §3.7 test row; reason recorded (already `ReadonlyArray<keyof AuthEnv>` at `sdk-model-service.ts:174`, **verified**). |
| Tuple not checked for duplicates | **applied** | `new Set(AUTH_ENV_KEYS).size === 15` added to B1 Accept and the §3.7 test row, with the reason the length check alone is insufficient (`keyof` collapses duplicates). |
| `lane-acp-spawn.spec.ts:54-58` missing from the Rewrite list; `PTAH_LANE_ENV_SPEC` resolved | **applied** | Added to the Rewrite list and B9 Accept 4 (cited `:53-59` after reading it: `:54` set, `:56` asserted, `:58` deleted); the `UNCONFIRMED` row is marked **RESOLVED** in `parity-inventory.md` §H. |
| `NATIVE_CLAUDE_AUTH_ENV` cited as `:105-117` | **applied** | Corrected to doc comment `:101-109`, const `:110-117`, in both the evidence table and B11's write list. **Verified.** |
| "36 of ~40 spawn paths" unchecked by the review | **not-applied** (no change needed) | The review did not dispute it, only declined to check it. Left as-is with its existing research provenance; it drives no decision that revision 2 changes. |
| Defect 3 `activeStrategy` at `:80`, `AUTH_ENV_VARS` at `:64-69` | **not-applied** (no change needed) | The review confirmed both as correct. |

### Parity gaps (review `## Parity gaps` 1-10)

Every one now has a `parity-inventory.md` row in the new **§I**. **applied** for all ten.

| Gap | Row | Resulting decision |
| --- | --- | --- |
| 1 — Claude agent's own tool subprocesses | I.1 | `keep` (strip model) |
| 2 — user stdio MCP servers and `${VAR}` expansion | I.2 | `keep` |
| 3 — ambient `CLAUDE_CONFIG_DIR` + Bedrock/Vertex/AWS | I.3 | `keep` |
| 4 — opencode/pi ambient provider keys | I.4 | `keep` (review asked for `remove-proposed`; **applied-with-change** — the strip model makes 8 of 9 keys survive, so a removal row would be wrong) |
| 5 — opencode/pi detection vs the child env | I.6 | `keep` + the new B9 Accept 3 assertion |
| 6 — Ptah-stored OpenRouter/Z.ai key via the `llm:setApiKey` global | I.7 | `move` under B7's positive fix; **conditional removal** under O-6 |
| 7 — custom `GROK_HOME` / `KIMI_CODE_HOME` | I.8, I.9 | `keep` + explicit per-lane threading |
| 8 — copilot lane host tokens | I.12 | `keep`; "do copilot/grok/kimi read env tokens at all" stays **UNCONFIRMED** and no test asserts a vendor behaviour |
| 9 — Codex usage probe loses proxy/cert vars | I.13 | `keep` — B10's list widened (R-H) |
| 10 — `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` | I.14 | `keep`, with the extra note that B11 must keep passing the **host** env to `firstByteTimeoutEnv` |

### Coordinator notes (SR) and the baseline correction

| Finding | Disposition | Reason |
| --- | --- | --- |
| **Baseline (B-1)** — #1719 is OPEN, not merged | **applied** | A warning box in `## Baseline and sequencing` and a rewritten **B0** state that #1719 is open (head `901698c9c2`), that B0 is a real blocking gate with two acceptable paths, and that every batch's baseline is a **branch**, not `main`. |
| **SR-1** — B9's acceptance is only negative | **applied-with-change** | The non-circular `lane-env-baseline.fixture.ts` requirement is added verbatim in intent (record the pre-edit key set, derive the expectation from the **recorded baseline**, never from the policy). **Changed**: under the strip model the positive assertion becomes "every recorded key survives **except** the documented strip-set members", which is a *stronger* claim than SR-1 asked for — it proves the subtraction set is exactly the strip set. Also: B9 Accept 1 no longer asserts `OPENROUTER_API_KEY`/`GEMINI_API_KEY` absent, because doing so would now pin the defect. |
| **SR-2** — config-home vars are a third category; `SYSTEMDRIVE`; mechanical union | **applied-with-change** | Applied: B2's invariant now has **three** categories (auth, identity, **config-location**); `SYSTEMDRIVE` added (re-verified absent from `build-safe-env.ts:50-81`, which does list exactly **32** names); the union is **derived mechanically** from the two source lists with a test; per-lane `options.env` threading specified for `GROK_HOME`, `KIMI_CODE_HOME`, `CLAUDE_CONFIG_DIR`, opencode via `openCodeDataDir()`; one parity row per variable (I.8, I.9, I.11) as `move`/`keep`. **Changed**: the *silent regression* SR-2 warned about is averted by **R-A**, not by the threading — under the strip base these variables flow anyway. The threading is retained for the reasons stated in B9 (keeping the child and Ptah's quota capture provably aligned, and preventing a later allowlist move from reintroducing it); this interaction is stated in the plan rather than left implicit. |
| **SR-2 (antigravity home var)** | **applied** — carried as **UNCONFIRMED** and a blocking precondition | Searched `libs/` for `ANTIGRAVITY_HOME`, `GEMINI_HOME`, `ANTIGRAVITY_CONFIG`, `GEMINI_CONFIG_DIR`, `ANTIGRAVITY_DATA`: **zero matches**; `provider-owner.resolver.ts:652` falls through to `~/.gemini` with no env var. Recorded as row **I.10** and a blocking precondition on B9, with what would confirm it. |
| **SR-3** — B10's hard-coded count | **applied** | "At most 13 entries" dropped; assertion is the shared anchored regex only. Reinforced by R-H, which *requires* the list to grow. |
| **SR-4** — B6's user-visible improvement | **applied** | B6 Accept 2 now asserts it explicitly: seed `process.env['ANTHROPIC_API_KEY'] = 'user-own-key'`, configure, assert it is **still** `'user-own-key'` — i.e. Ptah stops destroying a variable the user set (`api-key.strategy.ts:433`). |
| **SR-5** — four-vs-five removal count | **applied** | §O-2, `parity-inventory.md` §Count and the plan's R8 all corrected; `envSnapshot` (`:77`) stays `move` with its user-reserved remainder as **O-1a**. The count was then **recomputed mechanically from the rows** (see §3), which found the revision-1 tally wrong on every figure, not only the removals. |

---

## 2. Every user-reserved open decision after this revision

**Eight open decisions.** None is marked settled by this revision. O-4 is the only one closed, and
it was closed by the user (D-006, D-008).

| # | Decision | Status | Recommendation |
| --- | --- | --- | --- |
| **O-1a** | May a shell `ANTHROPIC_AUTH_TOKEN` configure a **third-party** provider at all? (#1719's own stated residual risk; `ANTHROPIC_AUTH_TOKEN` is the registry default for nearly every provider, `provider-registry.ts:400`) | **OPEN** — and revision 2 **un-did** revision 1's accidental settling of it (SC-2) | (ii) explicit per-provider opt-in |
| **O-1b** | Generalise the ambient capture from 3 variables to all 15 `AUTH_ENV_KEYS`? | **OPEN** | (i) generalise |
| **O-1c** | Where does #1719's capture live once the singleton retires (B14b)? | **OPEN** (mechanical, but recorded so B14b cannot silently drop #1719's fix) | (i) a startup-scoped `AmbientEnvSeed` injected into the resolver |
| **O-2** | Approve the capability removals | **PARTLY SETTLED** (D-008: the cross-provider ambient fallback, owned by the hotfix). **Remainder OPEN** — now **six** removals, see §3 | approve all six; keep B13 and B16 as separately-deferrable batches |
| **O-3** | One PR or a staged series | **OPEN** | three staged PRs — **regrouped in revision 2** (B8 → PR-2, B12 → PR-3) |
| **O-5** | **NEW.** Is ambient `ANTHROPIC_API_KEY` stripped from the opencode and pi lane children? | **OPEN** | (i) strip it |
| **O-6** | **NEW.** If B7's key-threading is deferred, does the Ptah-stored OpenRouter/Z.ai key stop reaching opencode and pi? | **OPEN** | (i) do the positive fix in B7 |
| **O-7** | **NEW.** Does the strip set also remove the user's **own** `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` from lane children (the corporate-gateway case)? | **OPEN** | (i) strip always |

Each of O-5, O-6 and O-7 carries, in the plan, an options table with a trade-off per option, a
recommendation, and a plain-language "what you gain / what you lose" note.

**O-4** — ship the credential-disclosure fix separately and first: **SETTLED BY THE USER, yes**
(D-006, D-008). Not reopened.

---

## 3. Every capability removal still needing the user's approval

**Six**, plus **one conditional**. Derived by counting the `remove-proposed` rows of
`parity-inventory.md` (8 rows total → 1 already approved as `OWNED BY HOTFIX` → 7 rows → 6
decisions, because two rows share one impact note). The derivation is in that file's `## Count`
section.

| # | Capability | Rows | Decision · batch | Plain-language impact |
| --- | --- | --- | --- | --- |
| **1** | `clearAllAuthEnvVars` / `clearAllTierEnvVars` — Ptah stops deleting provider variables from its own process env | `:93`, `:83` | O-2 · B14b + B8 | **You gain**: Ptah stops destroying `ANTHROPIC_API_KEY` or `ANTHROPIC_BASE_URL` that *you* exported (`auth-manager.ts:407`, `api-key.strategy.ts:433`) — an improvement for almost everyone. **You lose**: if you (perhaps unknowingly) relied on Ptah clearing your variable before it spawned a child, the variable now survives. The strip base is what makes that harmless, so these must not be removed before it lands. |
| **2** | `clearLeakedProviderIdentity` — the conditional 3-key blanker on the one-shot path | `:113` | O-2 · B11 | **You gain/lose nothing** — *provided* the strip base lands in the same release. On its own this removal reopens the exact defect its own rationale at `sdk-query-runner.service.ts:150-154` describes. A strict ordering constraint, not a judgement call. |
| **3** | `WorkspaceLlmResolver`'s ambient degradation — background work riding the chat session's auth | `:116` | O-2 · **B13 (deferrable)** | **You lose**: a cron job, commit-message generation or a setup/analysis run whose own provider cannot be resolved currently still **runs**, on whatever provider your chat session uses. It will now **refuse** with a named reason, so background work that silently succeeded will visibly fail until you configure its provider. **You gain**: it stops billing the wrong account and stops routing a private repo's content to a provider you did not choose for it. |
| **4** | `CURSOR_API_KEY` ambient-first precedence | `:121` | O-2 · **B16 (deferrable)** | **You lose**: if you have both a shell-exported `CURSOR_API_KEY` and a different key stored in Ptah, you currently get the **shell** one; you will now get the **stored** one. Anyone deliberately using the export as an override must update the stored key instead. **You gain**: cursor stops being the only provider where the environment beats your stored credential. |
| **5** | **NEW** — ambient `ANTHROPIC_API_KEY` no longer reaching the opencode and pi lanes | I.5 | **O-5** · B2 + B9 | **You lose**: exporting `ANTHROPIC_API_KEY` in your shell currently signs opencode in (`opencode-cli.adapter.ts:122` → `:690`) and drives its Anthropic provider; after the change you configure the key inside opencode or pi instead. **You gain**: your Anthropic key stops being handed to two third-party CLI binaries behind your back — the generalisation of the #1582 refusal already in the code at `api-key.strategy.ts:491-495`. The other **eight** keys on those detection lists are your own and keep working. |
| **6** | **NEW** — a user's own ambient `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` no longer reaching any lane child | I.17 | **O-7** · B2 + B9 | **You lose**: if you run a corporate Anthropic gateway by exporting these shell-wide so every tool routes through it, the CLI lane children stop inheriting that routing; you would configure the gateway as a provider in Ptah instead. **You gain**: the guarantee that no lane and no background run can pick up another provider's endpoint or token from the environment. **Note**: this *is* the task's core intent (failure scenario 3) — it is listed only because every capability removal goes to the user, and because revision 1 removed it silently. |
| **—** | **CONDITIONAL** — a Ptah-stored OpenRouter / Z.ai key no longer reaching opencode and pi | I.7 | **O-6** · B7 | **Only a removal under O-6 option (ii).** Under the recommended (i), B7 threads the key through `options.env` and **nothing is lost**. Under (ii): **you lose** a key typed into Ptah's own UI being visible to the opencode and pi lanes — `llm:setApiKey` silently loses a side effect you relied on, and you must export the key or configure it inside opencode. |

---

## 4. Everything marked UNCONFIRMED

Six items carried forward. **One was resolved** by this revision and is listed separately.

| Item | Status | What would confirm it |
| --- | --- | --- |
| **The antigravity config-home variable** (row **I.10**) — **NEW, and a blocking precondition on B9** | **UNCONFIRMED.** Searched `libs/` for `ANTIGRAVITY_HOME`, `GEMINI_HOME`, `ANTIGRAVITY_CONFIG`, `GEMINI_CONFIG_DIR`, `ANTIGRAVITY_DATA`: **zero matches**. `provider-owner.resolver.ts:652` falls through to `join(homedir(), '.gemini')` with **no env var at all**, unlike grok (`:648`) and kimi (`:650`) | The installed antigravity CLI's own docs or `--help`, the way `kimi-cli-usage.source.ts:74-75` records that `KIMI_CODE_HOME` was "verified against the installed CLI". **Do not guess a name.** Either there is no such variable (nothing to thread) or `provider-owner.resolver.ts:652` is itself a latent bug |
| Whether the Codex binary **reads** inherited `ANTHROPIC_*` at A28 | **UNCONFIRMED** (unchanged) | Observing the vendor binary. B10 asserts nothing about it; the fix is justified by the A20 asymmetry alone |
| Whether `freezeAuth` preserves present-`undefined` keys (`background-target-resolver.ts:37`) | **UNCONFIRMED** (unchanged); becomes moot once the positive `Record<string, string>` replaces present-`undefined` | A spec pinning the spread |
| Whether any spawn path samples the reconfiguration window (`auth-manager.ts:271` → `:308`) | **UNCONFIRMED** (unchanged); the window is proven by construction, a *sampling path* is not | The planned `auth-manager.reconfigure-window.spec.ts` makes it unreachable either way |
| Whether `ptah_task_close_out` has any LLM step | **UNCONFIRMED** (unchanged) | Reading `task-close-out.service.ts:198-239` end to end |
| Env mutation in the SDK's `core-*.mjs` chunks beyond `sdk.mjs:164`/`:171` | **UNCONFIRMED** (unchanged) | Auditing the bundle; the two known sites already prove `options.env` is authoritative |
| **RESOLVED** — `PTAH_LANE_ENV_SPEC` | **No longer UNCONFIRMED.** It is only `lane-acp-spawn.spec.ts`'s fixture (`:54` set, `:56` asserted, `:58` deleted), set by no source file | — |

### Claims this revision marked `Assumption`-grade rather than verified

| Claim | Why it is not verified |
| --- | --- |
| **B14a–B14e's per-sub-batch file lists** | Derived from R5's **grep** (213 `AuthEnv` references across 44 non-spec files), not from a dependency graph. `ptah_get_dependents` on `libs/shared/src/lib/types/auth-env.types.ts` never completed in the planning session and **this revision did not run it** (instructed not to). It remains a hard precondition on sizing B14b–B14e. |
| **The Electron DI phase that should register the resolver** (B14d) | Carried from revision 1 and still undischarged — the phase files under `apps/ptah-electron/src/di/` have not been opened by any pass. |
| **`ptah-electron` as the Nx project name** for `apps/ptah-electron` | The review flagged that it did not verify this against `apps/ptah-electron/package.json`, and **neither did this revision**. It appears in B14d's and B15's verify lines; confirm before running them. |
| **Whether A20 itself should also gain the proxy/cert names** | B10 adds them for the usage probe. Whether `codex-app-server-process.ts` needs them was **not measured**; recorded as a follow-up rather than folded in silently. |

---

## 5. What was deliberately preserved

Per the revision brief, this was a revision and not a rewrite. Kept intact:

- Every `file:line` citation that was correct — only the four demonstrably wrong ones changed
  (`provider-auth-resolver.ts` "zero references", `sdk-model-service.ts:105-117`,
  `acp-spawn-env.ts`'s path, `lane-acp-spawn.spec.ts`'s line range).
- All rationale. Where a claim changed, the old reasoning stays visible behind a `**corrected:**`
  note — including revision 1's allowlist argument, which is still correct *for the paths that
  already have an allowlist* and is the reason the allowlist model survives at all.
- The self-review's `## Items I deliberately did not treat as defects` record, and the parity
  inventory's `**Divergence from the research, recorded deliberately**` note about
  `AcpSpawnEnv.remove`.
- Every CLAUDE.md verification rule in the batch `Verify` lines, and the
  **"CLI lanes run ONLY focused checks"** block verbatim in the batch-breakdown preamble.
- The six `## Decisions` rows of revision 1, with the allowlist row marked **SUPERSEDED** and its
  evidence retained rather than deleted; four new decision rows added.
