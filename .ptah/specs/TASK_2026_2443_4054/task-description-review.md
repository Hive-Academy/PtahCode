# Gate 1 review: task-description.md and parity-inventory.md (revision 1)

Reviewer: claude lane (cross-side; the author was a codex lane). Scope: requirements only. I did not edit the artifacts or any source file.

VERDICT: REVISE

## Summary

The documents are thorough and their source citations are accurate (25 of 25 checked are correct). Traceability to #1732 is complete. Every request item maps to a requirement with normal, invalid-key and dependency-failure cases. Two Serious findings block approval:

1. The compatibility requirements F9.1 to F9.3 contradict each other for pre-split selections. Without a stored marker or a data rewrite, the stored state of an old key-backed selection is identical to the state of a later deliberate CLI choice.
2. The split silently changes the payer for existing `antigravity-cli` work (chat sessions and background roles) when a Gemini key is saved. Today that work bills the key. The inventory marks the related rows as "move" or "keep" and states "No row proposes removing a capability". A change of the default payer is user-reserved by the documents' own rule (Q2). The documents must flag it as such.

## Findings

| ID | Severity | Artifact:section | Finding | Evidence (file:line) | Required change |
| --- | --- | --- | --- | --- | --- |
| S-1 | Serious | task-description:F9.1-F9.3, Q1 | The F9 criteria cannot all hold at the same time. F9.2 says "preserve the prior payer". F9.1 says storage must never rewrite explicit new CLI selections. F9.3 forbids mutation on a settings read, and Out of scope forbids an automatic data rewrite. Settings save only the id per scope. A pre-split `antigravity-cli` selection with a saved key (which today bills the key) and a post-split deliberate `antigravity-cli` choice with the same key saved have identical stored data. A read-time rule cannot tell them apart and also stay stable across restarts. The same conflict applies to a legacy `openai-codex` selection when the home is API-active. F9.2 covers only the case "ChatGPT confirmed, dormant key", not this case. | `apps/ptah-electron/src/di/provider-session-composition.ts:522-531` (key injected by profile alone), `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:276-286` (billing set by slot presence), `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:628-654` (save by id and scope) | State the conflict explicitly. Split Q1 into two parts. (a) Restored sessions: evidence can settle this part (see Q1 below). (b) Settings selections and role pins: a user decision with concrete options (rewrite, marker or payer change). Add the legacy `openai-codex` plus API-active home case to F9.2. Remove "recommend ... on read" from F9.2 and replace it with a checkable criterion that depends on the Q1 answer. |
| S-2 | Serious | parity-inventory: Native execution rows "Antigravity own sign-in..." and "Gemini key passes to the Electron chat child..."; task-description: F3.1, F7.2 | Today every `antigravity` profile session uses the stored Gemini key if one exists. This is true for chat and also for adapter lanes and background roles (the memory curator is supported on `antigravity-cli`). After the split, F3.1 and F7.2 ("CLI-bound jobs never inherit a key merely because a slot exists") make the same selection bill the CLI sign-in. This is a change of the default payer for existing users. The inventory calls it a "move" and the Proposed Removals section says "None". The documents' own Q2 rule says such a change must escalate. It is not listed as a user-reserved item. | `provider-session-composition.ts:522-531`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:248-254,409-421`, `libs/shared/src/lib/providers/background-role-matrix.ts:111-112,166-167` | Add a "Behavior changes needing a user decision" section to parity-inventory.md. List the payer change for `antigravity-cli` chat, lanes and role pins when a key is saved, and also the Codex equivalent (a legacy `openai-codex` selection that becomes "selected but blocked" on an API-active home). Mark each as escalated to the parent. Link each to Q1 and Q2. |
| M-1 | Moderate | task-description: Out of scope, F1.4 | The issue says "Do not add them as Anthropic-registry providers". The document narrows this to "No new Anthropic registry traffic" and does not say that it changed the wording. F1.4 requires the validators to accept both ids, but those validators look up the registry (`getAnthropicProvider`) or `ANTHROPIC_PROVIDERS`. The existing native CLI cards are themselves registry entries. In addition, `CODEX_PROVIDER_ENTRY` has `requiresProxy: true`, and a schema comment calls `openai-codex` "an unrelated Anthropic-compatible proxy route". This contradicts the table that maps `openai-codex` to the Codex App Server. | `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts:28-34,60-72`, `libs/shared/src/lib/providers/provider-registry.ts:330-334`, `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts:42-46`, `libs/shared/src/lib/providers/entries/codex-provider-entry.ts:42-49` | Quote the constraint from the issue and give its intent: no Claude SDK or proxy traffic. State that a registry entry is allowed only as a native-route descriptor (like `antigravity-cli`), or that the ids go in a parallel list. Let architecture decide which. Add a checkable criterion: `ProviderEnvResolver` returns an empty environment for both ids, and no SDK or proxy environment is built for them. Ask architecture to confirm or correct the stale `requiresProxy` and the schema comment. |
| M-2 | Moderate | task-description: F5.1, Handoff | F5.1 says to replace "#1730's interim billing-derived label logic". #1730 is still OPEN, so the helper is not in `main` or in this worktree. | `gh issue view 1730` reports state OPEN. No helper is in `libs/frontend/chat/src/lib/settings/providers`. | Make F5.1 conditional. If #1730 has merged, replace its helper. If not, use id-derived labels directly and tell the #1730 owner. Add #1730 merge order to the Handoff dependencies. |
| M-3 | Moderate | task-description: Classification | The estimate "8–12 engineering days" and its 3–4 / 2–3 / 3–5 breakdown have no stated basis (no comparable task and no count of work items). This is gold-plating in a requirements document. | task-description.md, Classification section | Remove the estimate, or mark it "unvalidated, to be replaced by the architecture batch plan". |
| M-4 | Moderate | parity-inventory: Native execution, Billing | Two existing capabilities that touch the shared Codex home or the Gemini credential have no row. (1) The Codex system lane runs on the selected home with the account that home holds, and it uses a fixed `providerId: 'codex'`. After the split its payer and attribution follow the home account. (2) Usage-analytics collectors attribute by provider family, not by connection. | `apps/ptah-electron/src/di/codex-lane-composition.ts:158-167,208-216`, `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:176,242`, `libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts:169`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts:175` | Add a keep row for the Codex system lane, with a test: run a lane on an API-active home and on a ChatGPT home, and check the payer label and the spend owner. Add a keep row for the usage-analytics collectors, or put them explicitly out of scope with a reason. |
| M-5 | Moderate | task-description: F1.2, F4.8, F5.1, F8.3, F9.2 | Some requirements cannot be tested as written. F4.8 says "observed external account change" but gives no observation point. F8.3 says "keep home-level Codex aggregation honest", which is not a criterion. F9.2 says "recommend resolving it to the API identity on read", which is a recommendation and not a requirement. F5.1 says "or equivalent unambiguous labels", which leaves the acceptance value open. F1.2 lists eight states but does not map them to card or Overview fields. | task-description.md at the cited sections | Define when an external change is detected (for example: Settings open, card check, before dispatch). Replace "honest" with a measurable rule (for example: totals are labeled at home scope and are not split by key). Move the F9.2 recommendation into Q1. Let design fix the label strings at Gate 1.7, and cite them. Add a state-to-field table to F1.2 (or defer that table to the design spec, by name). |
| m-1 | Minor | task-description: Context | The text says "Use the requested D-3/D-4 names", but decisions.md still records D-3 and D-4 as "proposed — reported to parent". | `decisions.md` rows D-3, D-4 | State that the names are pending parent confirmation, as the text already does for D-5. |
| m-2 | Minor | task-description: F4.1, F4.3 | "Offer explicit key activation" and "use the saved key through native login without exposing it" need a new host action: read the stored secret on the host, then call `loginWithApiKey`. Today activation happens only inside `auth:setApiKey`. This is in scope, but it is a new capability and not parity. | `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:205-212,232-245` | Name the new host action, and require that the secret never goes to the renderer. Add a sentinel-secret test for this action. |
| m-3 | Minor | both: Source key / alias tables | The alias sets differ between the two documents. task-description.md uses `P/connection-drawer/...` and `R/handlers/auth/...`. parity-inventory.md uses `D/...` and `H/...` and adds X and Y. | Alias tables in both files | Use one alias table and share it between the two documents. |

## Traceability (request to requirement)

| Request item | Requirement | Normal / invalid key / dependency failure |
| --- | --- | --- |
| Gemini API and Codex API cards next to CLI partners | F1.1 | Yes / F1.2 / F1.1, F1.3 |
| Own status | F1.2, F1.3 | Yes / Yes / Yes |
| Own usage, limits, pricing | F8.1-F8.4 | Yes / F8.1 unknown / F8.4 read failure |
| One provider id per connection | Context table, F1.4 | Yes. Registry ambiguity: see M-1. |
| Not Anthropic-registry or SDK, no proxy | Out of scope, F7.2 | Wording narrowed: see M-1. |
| Native runtime and credential (#1583) | F3.1, F4 table | F3.1, F4.2 / F3.3, F4.4 / F3.2, F4.5 |
| Reuse billingMode / billingBasis | F3.1, F8.1 | Yes |
| Gemini first, Codex second | Scope, Handoff | Sequence only (acceptable) |
| One Codex home = one account until #1733 | F4, Out of scope | Yes |
| Replace #1730 helper with provider id | F5.1 | #1730 not merged: see M-2. |
| Protocol rule | NFR "Protocol and secrets" | Sentinel and throwing-store tests. Yes. |

## Consistency with decisions

- D-3, D-4: ids and names match. Their status is still "proposed" (m-1).
- D-5: slot reuse is correctly marked as pending architecture.
- D-6: consistent, except for the dependency on #1730 (M-2).
- D-7: `anthropic`, `claude-cli` and `anthropic-api` are kept. Consistent.
- D-8 (a)-(d): F1.4 and F5.3 cover all four touch points. Consistent.
- #1758 D-2, D-5 (one id per connection, new ids for API keys): consistent.
- #1758 D-6 (catalogue helper, proposed): F5.3 uses it correctly.
- #1758 D-7 (prefer no rewrite): consistent in intent, but S-1 shows that "no rewrite" and "preserve prior payer" conflict for settings selections.
- #1758 D-10 (one-way read alias for stored session identity): this is a precedent for Q1(a). The documents do not cite it.

## Q1-Q3 assessment

**Q1 (pre-split selection compared to a later deliberate CLI choice).** Only part of Q1 is user-reserved.
- Restored sessions: evidence can settle this part. A Gemini session seed records `billingBasis: 'api-key'` (`libs/shared/src/lib/types/session-runtime.types.ts:114-119`). Codex sessions record a billing mode (`libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:222-258`). A one-way read alias for stored sessions (seed with key basis to `gemini-api`, Codex API billing to `codex-api`) follows the #1758 D-10 precedent and needs no rewrite. Recommendation: architecture settles this part.
- Settings selections and role pins: this part is user-reserved (see S-1). The parent must present three options to the user. (A) A one-time, scoped rewrite at upgrade: `antigravity-cli` becomes `gemini-api` where a key was saved, with a notice. This is a data migration. (B) A stored marker for the post-split state. This adds new stored data, which D-5 and #1758 D-7 make a user decision. (C) No rewrite: the old id keeps CLI-login billing, and the user sees a one-time disclosure. This is a payer change. Recommendation: (A), limited to scopes with a saved key, with a visible undo. It keeps the current payer, and it is the most predictable choice. It still needs user approval.

**Q2 (standalone agy system lane with no connection id).** Evidence can settle this question. It is not user-reserved if the behavior does not change. The adapter reads the slot on each spawn (`antigravity-cli.adapter.ts:248-254,409-421`). Recommendation: keep this behavior. Show the payer from the slot state when the user selects the lane and when it runs, and record `billingBasis` for attribution. Change the F7.2 wording so that "CLI-bound" means an explicit `antigravity-cli` route id, not the system lane. Escalate only if the default payer of the lane changes.

**Q3 (externally activated Codex key, ambiguous old home totals).** Evidence can settle this question. `account/read` returns only the account type (`libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:102-107`), so Ptah cannot match the active key to its saved key. Recommendation: show "API key active, not saved in Ptah" on the Codex API card. Block runs through `codex-api` until a Ptah key is saved or the user confirms. Keep historical totals at home scope, with no rewrite (#1758 D-7). A user decision is necessary only if someone proposes a rewrite of history.

## Cites checked

| Cite | Result |
| --- | --- |
| `credentials-tab.component.ts:136-150` (Antigravity key block mount) | OK |
| `credentials-tab.component.ts:174-199` (Codex sign-in, key block, agent behavior) | OK |
| `auth-rpc.schema.ts:28-36` (slot constants) | OK |
| `auth-rpc.schema.ts:60-72` (`AuthSettingsSchema` registry refine) | OK |
| `auth-rpc.schema.ts:81-95` (`AuthDeleteStoredKeySchema`) | OK |
| `provider-session-provider-entries.ts:18-32` (`antigravity-cli`) | OK |
| `codex-provider-entry.ts:42-56` (`openai-codex`) | OK (see M-1 about `requiresProxy`) |
| `providers-settings-state.service.ts:667-736` (key status join) | OK |
| `api-key-methods.ts:181-223,237-245` (store, then Codex login, partial success) | OK |
| `api-key-methods.ts:283-326` (delete, then best-effort logout) | OK |
| `antigravity-acp-profile.ts:65-67,306-310,320-338` | OK |
| `codex-account-login-client.ts:64-77` | OK |
| `codex-account-probe.ts:351-387` (`account/read`) | OK (the request starts at line 352) |
| `codex-home-auth.service.ts:97-107` (`getBillingMode`) | OK |
| `provider-registry.ts:324-334` (`isBuiltInProviderId`) | OK |
| `provider-registry.ts:650-658` (`planOwnerProviderId`) | OK |
| `provider-env-resolver.ts:238-249` | OK |
| `background-target-resolver.ts:42-46` | OK |
| `provider-session-composition.ts:522-531` | OK |
| `workspace-provider-profile-resolver.ts:276-286,392-407` | OK |
| `session-runtime.types.ts:57,88-89,114-119` | OK |
| `connection-usage.ts:46-58` | OK |
| `codex-account-usage.service.ts:606-636` (skip of ChatGPT quota read for an API home) | OK |
| `provider-rpc.handlers.ts:322-352` (`model/list`) | OK |
| `antigravity-cli.adapter.ts:249-254,410-421` | OK |
| `plan-limits-snapshot.service.ts:454-467` | OK |
| `plan-limit-owner-discovery.service.ts:638-699` | OK |
| `provider-limit-card.view-model.ts:370-407` | OK |
| `providers-settings.component.ts:1277-1298` (focus recovery) | OK |
| `codex-api-key-block.component.ts:37-48`, `:55-72` (pre-save warning) | OK |
| `background-role-matrix.ts:96-201` | OK |
| `effective-route.ts:93-138` | OK |
| `CLAUDE.md:70-79` (Electron first) | OK |
| `credentials-tab.component.spec.ts:409-423,455-467,489` (inventory tests) | OK |

No wrong cites found.

## Parity check result

- Both key blocks: every function is listed (status read, retry, unreadable state, empty state, copy, input attributes, reveal, save, replace, cancel, remove, failure paths). Each has a keep or move decision and a test. No silent removal.
- CLI cards that touch keys: the Antigravity CLI card, the Codex sign-in, stale token, agent behavior and sandbox are listed.
- Gaps: the Codex system lane and the usage-analytics collectors (M-4). There is also a silent change of the default payer (S-2).
