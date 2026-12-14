# Research report — TASK_2026_2462_5686

## Summary

**R1** Provider-key discovery depends on the selected route (libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:511), and the reported inspector independently restricts additional cards to lane runs (libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:100).

**R2** Grok has only a session reader without an account reader (libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:258–269), discovery supplies no CLI session ID (libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:561), and the inspector omits installed owners without a run or session (libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:107).

**R3** The snapshot’s three-second cut (libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:351) can abort a nine-second idle probe without a retry reason, and the inspector hides failure reasons when windows survive (libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:266–310) and dates the last window (libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts:145), so a reset or unknown value can look like a stalled account even though the actual failure for #721c cannot be inferred from that display.

## R1 Ollama Cloud hidden without a Ptah CLI agent

### Evidence

1. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:206–211,511–515 — `if (STORED_KEY_PROVIDERS.has(driver))` is inside selectedProvider. The map's line 141 is outdated. Lines 297–375 enumerate the sources, none enumerates configured keys or decision settings.
2. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:681,811–818,845–851 — `agent.enabled && agent.providerId === 'ollama-cloud'`. Detected lanes cover Codex here. Ledger-only entries call `this.known(` and cannot establish a new live read. Selection and session context can also surface owners, so the agent requirement is conditional.
3. libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:386–403,439–444 — `async ownerForProviderKey(providerId: string): Promise<QuotaOwnerRef>`. A real key produces a credential owner. Otherwise `detailsFor` returns `unknownReason: 'missing-api-key'` on that same object (355). Agent sign-in can delegate to the same key.
4. libs/backend/lane-routing/src/lib/decision-model/decision-model.config.ts:194–210 — `getSelection(): DecisionModelSelection` validates stored configuration. libs/backend/lane-routing/src/lib/decision-model/decision-model.config.endpoint.spec.ts:39,446 — `kind: 'ollama-cloud'` also exists without a key in daemon mode.
5. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts:178–182 — `{ kind: 'provider-key', providerId: 'ollama-cloud' }` is already the non-agent path. libs/backend/auth-providers/src/lib/quota/readers/ollama-cloud-plan-usage.reader.ts:124 — `if (!credential) return reading('unsupported-config');`.
6. libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts:15–16,48 — `{{ providers().length }}` counts session plus provider rows. libs/frontend/chat/src/lib/services/session-stats/session-stats-source.ts:300–301 passes `owners: limitsSnapshot.owners`, but libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:100–110 iterates `for (const run of input.laneRuns)`. By contrast libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts:229–234 passes `this.planLimits.snapshot()?.owners ?? []` into dashboard grouping.

### Root cause

Two independent omissions explain why a Ptah lane appears to unlock the card. An enabled agent adds a discovery source. A run also adds an inspector group. Registration alone does not establish a run.

### How the panel should get the card

Add a bounded configured-Ollama source in discoverTargets alongside selected-provider, before ptah-cli and ledger fallback. Resolve ownerForProviderKey('ollama-cloud') once and test identityKind === 'credential'. Independently test DecisionModelConfig.getSelection().kind === 'ollama-cloud'. Use a narrow optional injected selection accessor wired at composition, without calling readiness, probing the daemon or conflating local Ollama with cloud. Include either match. For a decision-only missing key return known unsupported-config with missing-api-key, never infer cloud usage from the daemon.

### Proposed fix (file-by-file, minimal)

- libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:267–276,300,923–951 — register the source with fromSource, reuse entryFor without ptahCliId and known for missing keys. Preserve owner-key deduplication, distinct agent credentials and partial discovery. Keep the fingerprint check at libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:455–471.
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:165 — append eligible unrepresented Ollama owners using the existing sessionPlan and providerLimitCardVm helpers, with stable owner IDs and explicit missing-key notice. Share the supplement with R2. Exclude the session and represented run owners by key. Never manufacture a lane or spend.

### Tests to write first (failing)

- libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts — nonselected key alone, cloud decision alone without key, both, neither, same-key agent and different-key agent yield respectively one read, one known reason, one read, none, one and two distinct owners. No detection dependency.
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts — with unrelated session and zero runs, add one cloud card and preserve the missing-key notice. Adding a matching run does not duplicate it.

## R2 Grok missing

### Evidence

1. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:561–564,1029 — `if (isInstalled(detected, 'grok'))` separately adds the CLI-store entry. libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:550–551 — `cliStoreOwnerKey(cli, cliStorePath(cli))` identifies a store, without proving login. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts:345–364 asserts precisely this read target.
2. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts:117,185–192 — `...(context.cliSessionId && { cliSessionId: context.cliSessionId })`. Grok remains keyless with a dedicated switch branch. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:563 passes only owner and origin. A chat sessionId at line 619 is a different identifier.
3. libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:93,258–269,486–514 — `NO_USAGE_SOURCE_PROVIDERS: ReadonlySet<string> = new Set(['grok'])`. There is no account reader. `providerId === 'grok' && !target.cliSessionId` skips the local reader and returns no-usage-source with unavailableReason no-open-session. The API credential case additionally names api-key-no-subscription-quota.
4. libs/backend/auth-providers/src/lib/quota/readers/grok-session-usage.reader.ts:30–41,50–56 — `run('grok', ['usage', target.cliSessionId], controller.signal)` supplies only token and cost totals with `windows: []`. libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts:901–907 — `expect(localReader).not.toHaveBeenCalled()` until a session ID is provided. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:285 forwards `cliSessionId: row.cliSessionId` when available.
5. libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:100–110,137–145 — `[...providers].map` starts from runs only, and `?? 'No usage source'` handles an existing group. libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:448–455 explicitly accepts `owner.status === 'no-usage-source'` in the dashboard. libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts:164–186,229–236 exercises Grok there.

### Root cause

Installation proves neither a subscription quota source nor a Ptah session. The backend intentionally reports no account source. The inspector separately omits the owner outside the run/session roster. A no-source status alone does not filter a represented Grok owner.

Git pickaxe and patch history for libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:211,561 and libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts:117,185 show 3f6212469f added keyless Grok and a session branch, 0b305d45cd added separate login-gated discovery and billing, 76c137ee32 removed the login gate and f121bc744d added selected provider-session routing. No removal from the keyless set or move out of CLI_STORE_CLIS explains this. Commit 6f2dad4c4e removed the private billing reader and registered the no-source exception at libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:93. Its rationale records that the then-tested official CLI lacked noninteractive account JSON. This is repository history, not a claim about every CLI version.

### How the panel should get the card

Reuse the discovered CLI-store owner. Supplement the inspector with an honest usage-only card when no session or lane represents it. Render actual scoped localUsage or run totals when present. Preserve live limit evidence and reported windows. An installed CLI by itself cannot supply a percentage.

### Proposed fix (file-by-file, minimal)

- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts — share R1's owner supplement. Reuse the no-source card, provide a session-specific explanation for no-open-session, and avoid double-counting local totals alongside run totals. Keep credential-specific reasons ahead of the generic fallback.
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts:119–153 — use planLimitReasonLabel for unavailableReason when statusReason is absent. Keep a reported limit hit visible. Leave discovery, keyless membership and account-reader policy intact. For session lookup use only an existing trusted Ptah run binding via lane lookup. Never use a chat ID or an arbitrary latest session as a global account total.

### Tests to write first (failing)

- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts — installed CLI-store snapshot, unrelated session, no runs gives one Grok card with no fabricated usage. Adding a matching run keeps one card and its real totals.
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts — no-open-session shows NO_OPEN_SESSION_LABEL, an API-key reason takes priority, and live evidence still outranks no source. Retain libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts:884–917 as the reader boundary.

## R3 Second Claude account shows "No reading" with stale data

### Evidence

1. libs/backend/auth-providers/src/lib/accounts/usage-profile-roots.adapter.ts:18–25 — `account.state === 'signed-in' && account.identity_ref`. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:575–585 passes `claudeUsageDir: { kind: 'stored-profile-usage', profileId, canonicalConfigDir }` for each valid identity. libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:144–147 accepts `/^[0-9a-f]{64}$/`. This path derives the account from the stored digest, while ownerForClaudeAccount at 465 resolves live account data.
2. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:275,1013–1019 — `isStoredDirRead(existing) && isAmbientSessionRead(entry)` allows same-key ambient session replacement. A named session does not override the stored read (libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts:255). libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts:142–168 requires `owner.identityKind === 'account'` for stored reads. Without a session or directory it returns NO_OPEN_SESSION. A lane key alone can therefore be ledger-only (libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:845–851).
3. libs/backend/auth-providers/src/lib/quota/readers/claude-plan-usage.reader.ts:219 — `if (target.claudeUsageDir) return invalidSource('no-open-session');` triggers the idle fallback at libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:218–236. libs/backend/auth-providers/src/lib/quota/readers/claude-cli-plan-usage.reader.ts:25–30,46–51 — `verifyAccount: (account) => claudeAccountOwnerKey(account) === target.ownerRef.key`. Invalid paths and identity mismatches fail closed. libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts:69,144–154 uses a certified environment and checks the child account before usage. The email and organization formula matches libs/backend/agent-sdk/src/lib/helpers/claude-identity-reference.ts:16–24 and libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:131–146,166–170.
4. libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:304–314,750–778 — `JSON.stringify([target.ownerRef.key, dir.profileId, dir.canonicalConfigDir])` distinguishes probes and flights. Stored reads bypass the ordinary 30 s cache. Lines 191–195,228–230 use `Math.min(300_000, PLAN_USAGE_CACHE_TTL_MS * 2 ** (consecutiveFailures - 1))` even for refresh during failure cooldown. libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts:233,277 and libs/backend/auth-providers/src/lib/quota/readers/claude-cli-plan-usage.reader.spec.ts:56,80 cover separation and rejection.
5. libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:284–300,521–528 — `entries.map((entry) => this.ownerSnapshot(` reads all eligible owners concurrently. `refresh && matchesConnection(scope.selectedProviderId, entry)` and same-provider key matching scope only the forced cache bypass. A known entry returns directly (329). A normal pull can reuse the 30 s scope snapshot (107,169–182).
6. libs/shared/src/lib/utils/plan-limits/evidence-precedence.ts:17,27–41 — `LIMIT_LOOKUP_DEADLINE_MS = 3_000` applies to anthropic, pinned in its spec at 189. libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts:32 — `CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS = 9_000`. libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:351,369–375,389–405 calls `controller.abort()` first, then emits service-unavailable with ledger windows and **no typed timeout reason**. A probe succeeding at four seconds loses to this deadline.
7. libs/frontend/core/src/lib/services/plan-limits.store.ts:68–78,420–454 — `const waiting = applied.owners.filter(inBackoff)`. No reason means no backoff retry. The clock at 189–190 updates relative time. libs/frontend/chat/src/lib/services/vitals/usage-vitals.view.ts:88–91 reloads on `planLimits.snapshot() === null || stalled`, where stalled measures clock lag. The inspector starts no timer (libs/frontend/chat/src/lib/services/session-stats/session-stats-source.ts:171–175). No continuous selected-account poll was found.
8. libs/frontend/core/src/lib/services/plan-limits.store.ts:89–90,127–136,411 — `if (current && next.generatedAt < current.generatedAt) return;` rejects older snapshots globally. libs/frontend/core/src/lib/services/plan-limits-snapshot-carry.ts:43–53 carries only missing expired allowances with `window.resetsAt <= at` for readable statuses, never overwriting a matching replacement. Separately libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:580–605 can return stale cached evidence with `statusReason: reading.statusReason` on transient failure.
9. libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:266–310 — stale gets a generic refresh failure, then `if (snapshot.status === 'available' || windowCount > 0) return [];` hides other failure causes with evidence. libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts:145,168 uses `newestObservedAt(windows)` for the age. libs/shared/src/lib/utils/plan-limits/limits-view.ts:354–369 sets `valueText = 'No reading'` for unknown amounts and passed resets. The age measures evidence, not the last attempted refresh.

### Root cause

A slow stored-account probe can be cancelled six seconds before its own deadline. The outer fallback discards the timeout cause needed for scheduled retry. Independently, an unavailable owner with old evidence loses its explanation during rendering. These are concrete defects. The visible text cannot distinguish this sequence from a ledger-only account, an identity rejection, or an actual unknown amount. A 49-minute age is not a cache TTL.

### How the panel should get the card

Keep the full account key and the verified profile root together through discovery, idle probe, ledger and renderer. A matching live route can report immediately. An idle profile needs time to complete its own probe. A historical key without a trusted route can show evidence and a reason only.

### Proposed fix (file-by-file, minimal)

- libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:349–405 — for anthropic targets carrying claudeUsageDir use the existing 12 s slow allowance capped by remaining snapshot time. Keep the 24 s total and 12 s reservation (106–109,284). On real deadline exhaustion retain ledger evidence, mark non-cacheable and set statusReason cli-timeout for the interrupted idle probe. Use usage-budget-exhausted if no time remained to start. Preserve unrelated error semantics.
- libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:183–195,228–230,250–256 — expose the computed retryAfter on retryable probe failures including memo hits, aligned with cooldown. Do not retry identity failures automatically. libs/frontend/core/src/lib/services/plan-limits.store.ts:427–455 already schedules bounded retries for cli-timeout and timed failures. Avoid a new poller.
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:266–352 — keep the specific cause visible for stale and unavailable owners with windows via planLimitReasonLabel. Preserve active evidence and scope merging. libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:215–228 already gathers notices. Distinguish the age of previous evidence from a successful refresh.

### Tests to write first (failing)

- libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts — fake timers with a fast session A and stored profile B returning at 4 s. Both owners succeed on pull and push even when only A has refresh=true. A hanging B yields a typed timeout with its own ledger evidence within 24 s. Keep the Ollama 3 s case at 889.
- libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts — repeated idle failures expose the correct next retry instant, do not spawn early, recover independently of A, and never substitute A on account mismatch.
- libs/frontend/core/src/lib/services/plan-limits.store.spec.ts — feed the actual timeout fallback for B alongside fresh A, verify a bounded reload and replacement of B’s reset allowance only. Existing carry tests are here at 199 and 907. There is no separate plan-limits-snapshot-carry.spec.ts in this worktree.
- libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts (new) — stale and unavailable B with a passed five-hour reset and cli-timeout or account-unverified show the exact cause and previous observation age, without a current percentage. A keeps its weekly value. Include no-open-session with historical evidence. Preserve libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.accounts.spec.ts:107 and libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts:177,255 as isolation controls.

### Why account one works and account two does not

A fast verified session or successful idle read can explain #227d. A distinct lane owner can survive only as evidence, or #721c can require an isolated idle subprocess. The separate account/session and lane fixture at libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts:199 demonstrates this distinction. Neither suffix identifies a route, sign-in state or timeout. A second visible Claude card does not prove a second signed-in profile. Nothing establishes that either user's credentials are defective.

### Is "No reading" the correct state for any real case here?

Yes, as a numeric placeholder. libs/backend/auth-providers/src/lib/quota/readers/claude-plan-usage.reader.ts:350–365 leaves usage absent without numeric utilization. After reset the previous percentage must also stay unavailable. libs/shared/src/lib/utils/plan-limits/limits-view.ts:403 uses RESET_PASSED_BADGE. For a failed read show the actual reason alongside the row. libs/shared/src/lib/utils/plan-limits/plan-limit-reason-labels.ts:19–31,71–89 defines PLAN_LIMIT_REASON_LABELS['cli-timeout'] (“Usage read did not respond in time”), ['account-unverified'] (“Usage account could not be matched to this account”), ['usage-budget-exhausted'] and NO_OPEN_SESSION_LABEL for unavailableReason no-open-session. Never infer a login failure from a missing percentage.

## Shared contract notes

No wire change is required. libs/shared/src/lib/types/plan-limit.types.ts:208–229,250–256,287–294 already carries missing-api-key, no-open-session, typed failures and retryAfter. Keep directories, credential references and CLI identifiers backend-only. The source label can be internal to discovery. Extend PlanOwnerOrigin at libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:120–127 if using a new origin. The decision schema at libs/backend/lane-routing/src/lib/decision-model/decision-model.types.ts:18 uses the cloud discriminant directly. The existing LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG registration is in libs/backend/lane-routing/src/lib/di/register.ts:222 and its symbol is in di/tokens.ts:23. Inject only getSelection through an optional narrow port, avoiding a runtime import cycle.

libs/shared/src/lib/types/rpc/rpc-providers.types.ts:266–277 and libs/shared/src/lib/types/rpc/rpc-lane-plan-limits.contract.spec.ts:146–154 pin provider:getPlanLimits parameter/result aliases. Diverging the RPC mapping from those aliases would fail the type assertions. No contract spec should fail for these changes. Globally moving anthropic to the slow set would fail libs/shared/src/lib/utils/plan-limits/evidence-precedence.spec.ts:189. The proposed stored-target exception avoids changing that shared policy.

## Batch plan

Paths below use the unique filenames cited above. Each row owns its tests. A and B can start together. C and D can also proceed against fixtures.

| Batch | Layer | Regression | Files to write | Files to read | Dependencies |
|---|---|---|---|---|---|
| A | Backend | R1 | plan-limit-owner-discovery.service.ts and its spec | decision-model.config.ts, lane-routing di/tokens.ts, provider-owner.resolver.ts, plan-owner-read.ts | None |
| B | Renderer | R1, R2 | stats-limit-view-model.ts, provider-limit-card-vm.ts and both specs | inspector-limits-lanes.component.ts, session-stats-source.ts, plan-limit-tiles.ts, plan-limit.types.ts | None for fixtures, A for integration |
| C | Backend | R3 | plan-limits-snapshot.service.ts, plan-usage.service.ts and both specs | claude-idle-usage-probe.service.ts, claude-cli-plan-usage.reader.ts, evidence-precedence.ts, plan-limits.store.ts | None |
| D | Renderer | R3 | plan-limit-tiles.ts, plan-limits.store.spec.ts, new libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts | stats-limit-view-model.ts, plan-limit-reason-labels.ts, plan-limits-snapshot-carry.ts | C for timeout integration, B owns the stats spec |
| E | Shared | All | None | plan-limit.types.ts, rpc-lane-plan-limits.contract.spec.ts, evidence-precedence.spec.ts | Review A–D against existing contracts |

D can exercise buildStatsLimitViewModel through its dedicated reasons spec. B owns the existing stats spec, including any shared fixtures.

## Risks

- Keep key resolution and owner verification before cloud HTTP. A decision selection alone grants no network permission. Never revive the private Grok billing endpoint.
- Deduplicate by full connection and owner identity. A shared agent key may match the provider key, while two different credentials must remain distinct. The inspector already deduplicates matching session tile IDs, which misses empty cards. Supplement only the requested providers.
- Never substitute an ambient or last successful account for an unverified directory. Do not use a four-character chip as identity, expose paths, or log raw credentials. Never report a reset percentage as current.
- Bound parallel reads by the existing absolute deadline. Keep cancellation and non-cacheable partial responses. Unbounded retries could repeatedly start subprocesses. Preserve the store’s attempt cap and jitter.

## Decisions

| Decision | Options considered and evidence | Reversible |
|---|---|---|
| Target the session inspector | Its literal heading and count match. Dashboard libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts:86–103 has a description and limit counts. The context named the wrong primary renderer. | Yes |
| Add provider discovery and supplement the two missing inspector providers | Changing only selection misses decision-only owners. Showing every ledger entry would broaden a session surface. libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:379 preserves source order. | Yes |
| Show honest Grok usage only | Existing local command and evidence versus a removed private reader. libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.ts:153 returns “no usage source” for this state. | Yes |
| Give stored Claude reads a targeted budget and preserve causes | The 3 s cut precedes the 9 s probe. Global deadline increases, identity relaxation and clearing all caches are unsupported by the fixtures. | Yes |
| Keep the current wire format | Existing reason fields cover all cases. No new secret-bearing identifier is needed. | Yes |

**History and verification.** HEAD and local main both resolved to 3cf880c186 and the tracked diff was empty. The first-parent comparison for ee78482c50 (#1789) shows styling changes to provider-lane-limit-tile.component.ts and its spec among limit files. The run-based selection predates that merge. eae60fb1f7 introduced the dense card integration, 23a6711e14 retained stale notices, dd317d9a4b added bounded renderer retry, 62c64000b4 unified names, and e84c2e0b8f plus eb80040f32 changed Codex API ownership and attribution. These changes do not restore Grok account reads or enumerate cloud decisions. The context’s route and agent inventory are supplied observations, not a live inventory check. Evidence is from source, existing test fixtures and Git history. No application, credentials or test runners were accessed.

## Clarifications Needed

Only the historical trigger for #721c remains indeterminate. A sanitized reproduction with synthetic owners or an already redacted event showing origin (stored, session or ledger), elapsed time, status, statusReason, unavailableReason, whether reset passed and whether utilization was present would distinguish the paths. No account identifiers, paths, logs containing secrets or credential access are needed. The proposed tests and fixes can proceed independently.

