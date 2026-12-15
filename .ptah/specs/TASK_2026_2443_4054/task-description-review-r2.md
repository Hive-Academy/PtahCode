# Gate 1 re-review (revision 2): task-description.md and parity-inventory.md

Reviewer: claude lane (cross-side; the author was a codex lane). Scope: narrow re-review as the brief sets it. I did not edit the artifacts or any source file. I did not reopen the user decisions D-12, D-13 and D-14.

VERDICT: APPROVED

No Blocking or Serious finding stays open. Revision 2 resolves all ten revision-1 findings. The documents apply D-12, D-13 and D-14 consistently. The revision adds no new Blocking or Serious issue. Four new findings (one Moderate, three Minor) are for architecture and design to close. They do not block Gate 1.

## Revision-1 finding status

| ID | Status | Reason |
| --- | --- | --- |
| S-1 | RESOLVED | D-14 removes the conflict. F9.2 keeps all selections and pins unchanged and drops "preserve the prior payer". F9.4 limits the read alias to session seeds. Q1(b) is closed by D-14. |
| S-2 | RESOLVED | parity-inventory.md has a "Behavior changes needing a user decision" section. It lists all four payer changes as APPROVED (D-12/D-13), with links to Q1 and Q2. The native rows say "move (user-approved behavior change, D-12)". |
| M-1 | RESOLVED | Scope quotes #1732 and gives the intent (no Claude SDK or proxy traffic). It allows a native-route descriptor or a separate list. F1.4 asserts `ProviderEnvResolver` returns `{}` and no SDK or proxy builder runs. Handoff asks architecture to fix `requiresProxy` and the schema comment. |
| M-2 | RESOLVED | F5.1 covers both merge orders of #1764 and all D-9 call sites. Handoff lists the #1764 order. |
| M-3 | RESOLVED | The day estimate is gone. "Estimate L, to be replaced by the batch plan" is acceptable. |
| M-4 | RESOLVED | New keep rows for the Codex system lane and the usage-analytics collectors. F7.3 and F8.1 add tests. |
| M-5 | RESOLVED | F4.8 names the observation points. F8.3 gives a measurable home-scope rule. F9.2 has no recommendation. F1.2 and F5.1 defer the state-to-field table and label strings to `design-spec.md` at Gate 1.7, by name. |
| m-1 | RESOLVED | Connection identities says the D-3/D-4 names await parent confirmation. |
| m-2 | RESOLVED | The new host action "activate saved Codex key" is named, is marked "new" in the inventory, and has a sentinel and throwing-store test. |
| m-3 | RESOLVED | One source key in parity-inventory.md, linked from task-description.md. All prefixes that I checked resolve. |

## D-12, D-13 and D-14 consistency check

| Check | Result |
| --- | --- |
| No key fallback for CLI ids (D-12) | OK. Connection identities: "exactly one credential kind. No fallback". F3.1: only `gemini-api` passes `GEMINI_API_KEY` and seeds `billingBasis: 'api-key'`. F4.8: `openai-codex` never logs in with a key or incurs API spend. Both D-12 removal sites have "move" rows. See N-2 for a third slot-read site. |
| Standalone agy lane (D-13) | OK. F7.2 maps the standalone lane to `antigravity-cli` and asserts zero key-slot reads on spawn. Q2 says D-12/D-13 supersede D-11 for agy. The inventory row moves the key-backed lane to `gemini-api` only. |
| No migration text (D-14) | OK. No rewrite step, marker or undo remains. Scope: "D-14 leaves stored selections intact". The inventory row "Old selections and session seeds" is "keep (D-14)". F9.4 is a read-only alias for session seeds (D-11 Q1(a), kept by D-13). It is not a settings migration. |
| Hint criteria testable (D-14) | Mostly. F9.3 gives placement (CLI card and drawer), targets, copy source, disappearance on key removal or switch, and "no assignment change". The meaning of "selected" and the unreadable-key case are not defined. See N-1. |
| Codex parity with D-12 | OK. F4.1/F4.2: at most one Codex id can run per home state. F9.2: `openai-codex` on an API-active home stays selected but blocked. |

## Revision 2 changes list

The list is accurate. Each of the ten items matches a change in the documents. No changed section is missing from the list. Small note: the list does not mention that D-12/D-13/D-14 replaced the U-1 option A placeholder. The S-1 and S-2 items cover this through their decision ids, so no change is necessary.

## New findings

| ID | Severity | Section | Finding | Evidence | Required change |
| --- | --- | --- | --- | --- | --- |
| N-1 | Moderate | task-description F9.3 | The hint trigger "a CLI provider is selected" is not defined. It is not clear whether it means the effective main agent in the active scope, any scope (global, app, workspace), a role pin, or an agent assignment. It is also not clear whether an unreadable key counts as "saved", or how the Codex hint combines with the "selected but blocked" state on an API-active home (F9.2). A tester cannot write the negative cases. | task-description.md F9.2, F9.3; D-14 says "the selection is the CLI provider" | Define "selected" (recommended: the effective main agent, or any role pin or agent assignment, in the scope that Settings shows). State whether an unreadable key shows the hint. State that the blocked state takes precedence over the hint on an API-active home, or that both show. Design can fix this at Gate 1.7, but the criterion must name the triggers. |
| N-2 | Minor | task-description F3.1; parity-inventory "Profile injects Gemini key into chat" | D-12 names two removal sites. A third site sets `billingBasis: 'api-key'` from slot presence, keyed by profile `antigravity`. Both `antigravity-cli` and `gemini-api` share that profile. F3.1 forbids the result, and the inventory row cites the lines, but the site is not named as a removal point. If architecture keeps it, `antigravity-cli` sessions are recorded as API spend. | `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:281-287` (`providerSessionBillingBasis`); `apps/ptah-electron/src/di/provider-session-composition.ts:526-529`; `provider-session-open-request.ts:289` (`apiKeyEnv(input.profile)`, keyed by profile) | Name all key-slot reads keyed by profile (composition, adapter, resolver, open request) in the handoff. Require that each one keys by provider id. |
| N-3 | Minor | task-description F6.2, F7.3; Connection identities | Connection identities says "no fallback" applies to system lanes. The Codex system lane keeps the family id `codex` and bills the account of the home. This is consistent with one account per home, but the documents do not say which provider id the lane maps to, while the agy lane maps to `antigravity-cli` explicitly. | `apps/ptah-electron/src/di/codex-lane-composition.ts:165,214` (`providerId: 'codex'`) | State that the Codex system lane takes the id of the confirmed home account (`openai-codex` or `codex-api`), and that this is not a fallback under D-12. |
| N-4 | Minor | parity-inventory acceptance tests | Two cited specs assert the behavior that D-12 removes for CLI ids. The inventory gives them as acceptance evidence without a note that their expected result changes for `antigravity-cli`. | `antigravity-cli.adapter.acp.spec.ts:415-420` ("puts the stored antigravity key in the agent env"); `antigravity-acp-profile.spec.ts:146-153` (key env selects `gemini-api-key`, else `oauth-personal`) | Mark these specs as "rewrite: expected result inverted for `antigravity-cli`, kept for `gemini-api`". This keeps a test change from looking like a silent test removal. |

No new finding is a removal or a user-reserved decision. N-2 does not change D-12. It only completes its list of sites.

## Cites checked (new or changed in revision 2)

| Cite | Result |
| --- | --- |
| `apps/ptah-electron/src/di/codex-lane-composition.ts:158-167,208-216` (fixed `providerId: 'codex'`, selected home) | OK |
| `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:176,242` | OK |
| `libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts:169` (`providerId: 'antigravity'`) | OK |
| `L/cli-adapters/codex/codex-rollout-usage.reader.ts:175` (`providerId: 'codex'`) | OK |
| `R/chat/provider-session-host/provider-session-open-request.ts:289` (`apiKeyEnv(input.profile)`) | OK |
| `H/effective-route-method.ts:201-220` (provider-session rows from auth status) | OK |
| `Y/antigravity-acp-profile.spec.ts:136-160` (key env merge and auth method choice) | OK (see N-4) |
| `L/cli-adapters/antigravity-cli.adapter.acp.spec.ts:416` (stored key test) | OK (see N-4) |
| `D/` prefix for `antigravity-api-key-block`, `codex-api-key-block`, `codex-sign-in-block` | OK (files are in `connection-drawer/`) |

Revision-1 cites were all correct and the revision did not change them, so I did not check them again.
