# Final code logic review
Verdict: REVISE
Review family: kimi-code. Implementer families: codex, antigravity, claude (coordinator corrections).

## Blocking

1. `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts:197-242`, wired at `libs/backend/lane-routing/src/lib/di/register.ts:337-350` — Failure classification still bypasses `DecisionGuard`. A failed lane completion on a cold local or remote Ollama model sends a POST whose body names the model. The saved short `target.timeoutMs` applies. No residency, memory, load-budget, or shared-backoff check runs. This preserves the load that R26 and R34 prohibit. **Fix:** inject the shared guard into this caller. Admit before the POST and settle every ticket in `finally`. Add local and remote cold fixtures that assert zero POST requests.

## Serious

1. `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:486-493,507-515,532-534` — An alias change during roster ranking now drops the reminder. `settlePreflight` has already set `routedRevision`, and `queueReminder` has consumed `reminderGeneration`. The early return performs no rerank or later retry. `actOnRevision` then skips the same revision at `host-routing.coordinator.ts:375`. A normal first-bind race can therefore remove the required reminder for the whole scope. **Fix:** clear the old route and rerank with the current session key, or reset the state so a retry is scheduled. Change the fixture to require delivery under the new key.

2. `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:1428-1432` — Spawn routing passes the raw SDK session id as `callerSessionId`. `PreflightReuseCache` is keyed by tab id. The route-decide path already performs the required mapping at `protocol-dispatcher.ts:3447-3455`. Consequently, `rankForSpawn` reads the wrong cache key at `route-decide.service.ts:310-318` and writes null proposal fields for ordinary automatic and pinned spawns. **Fix:** pass `deps.getSessionTabId?.(callerSessionId) ?? callerSessionId` as the routing cache key. Add a test with distinct SDK and tab ids.

3. `libs/backend/lane-routing/src/lib/route-decide.service.ts:310-318,394-402` and `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:520-526` — Calibration stores `overallConfidence`, not the recorded proposal's confidence. For a real low-confidence answer, `preflight-answer.ts:150-157` puts the proposal confidence in `modelProposal.confidence` and leaves the answer confidence null. `overallConfidence` is therefore null exactly when a low-confidence proposal exists. R33 loses the requested confidence in gate, automatic, pinned, and reminder routes. **Fix:** derive calibration confidence from the recorded `modelProposal.confidence` values. Use the minimum when both proposals exist, or store separate confidences.

4. `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:95-100` — The persisted proposal fields can combine values from different stages. `route-record.registry.ts:35-36` sets top-level `routeFacts.proposalConfidence` from the gate proposal. Line 99 prefers it over the pre-flight calibration confidence. A gate route with unequal confidences stores pre-flight proposal labels beside the gate confidence. **Fix:** persist a separate calibration-confidence field through the record, schema, store, and migration. Alternatively, redefine the existing field and use calibration first. Add a test with unequal gate and pre-flight confidences.

## Moderate

1. `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:185-200` — A late end event for a displaced session clears the replacement session's tab state. `SessionControl` can emit after asynchronous teardown at `session-control.service.ts:487-502`. The old alias resolves to the tab, after which the callback clears every alias and deletes the current state without checking `latestSessionKey`. Existing reminder routes then fail before spawn. This loses in-memory routing state, not lane configuration or persisted user data. **Fix:** perform tab-wide cleanup only when the ended id is current. For an old alias, clear only that alias and its own route records.

## Minor

None.

## Earlier findings re-checked

| Review | Finding | Fixed | Note |
| --- | --- | --- | --- |
| Wave 1 Serious 1 | Antigravity seed alias lacked measured effort | Yes | `capability-seed.asset.ts:280-291` now pins `high`; the asset spec checks every target. |
| Wave 1 Moderate 1 | Load reservation required a guaranteed settle | Yes | Every `DecisionCaller` send settles in `finally` at `decision-caller.ts:262-284`. Blocking 1 is a separate direct caller. |
| Wave 2-3 Blocking 1 | `DecisionCaller` allowed guardless sends | Yes | The guard is required and guardless branches are gone. The failure classifier remains outside that class. |
| Wave 2-3 Serious 1 | Gate, automatic, and pin routes lacked calibration | No | Records now exist, but Serious 2-4 leave their session lookup and confidence incorrect. |
| Wave 2-3 Serious 2 | Reminder routes stored null calibration | Yes | Rule labels and proposals are supplied at `host-routing.coordinator.ts:520-526`; confidence is Serious 3. |
| Wave 2-3 Moderate 1 | Unknown effort became an empty known list | Yes | `gather.ts:668-674` now omits unknown effort evidence. |
| Wave 2-3 Moderate 2 | Invalid user seed lost the last valid seed | Yes | `seed-layer.ts:41-48` retains it; deletion still selects the asset. |
| Wave 2-3 Moderate 3 | Alias races left stale route records | No | Old records are cleared, but Serious 1 drops delivery and Moderate 1 mishandles late teardown. |
| D47 | `modelConfiguredChange` was removed | Yes | The output remains and `routingBadgeChange` is additive. |
| AB4 / AB4b | Spawn facts and outcome persistence | No | Effective facts and four fields persist; Serious 4 covers the missing correct confidence. |

## Callers outside the diff

| Export | Caller | Safe |
| --- | --- | --- |
| `DecisionCallerDependencies.guard` | `lane-routing/src/lib/di/register.ts:96-107,211-220,359-365` | Yes, for all `DecisionCaller` users. |
| `DecisionModelFailureClassifier` | `lane-routing/src/lib/di/register.ts:337-350` | No; Blocking 1. |
| `RouteRecordRegistry.store` | `route-decide.service.ts:262,319,396` | No; Serious 2-4. |
| `candidatesFor` | `pipeline/phase-plan.ts:203` | Yes; `laneOnly` defaults to the old behavior. |
| `MatrixLoadInput.catalogLanes` | `pipeline/gather.ts:665-676` | Yes; the field is optional. |
| `formatRoutingReminder` | `host-routing.coordinator.ts:540` | Yes for formatting; delivery has Serious 1. |
| `SpawnAgentResult.routing` | `protocol-dispatcher.ts:1498,1514-1524`; `mcp-response-formatter.ts:1879-1885` | Yes; the field is optional and compact. |
| `LaneOutcomeRecord` fields | `lane-outcome-recorder.service.ts:196-199`; `lane-outcome-reader.service.ts:121-129` | Structurally yes; semantics have Serious 4. |
| Route namespace methods | `protocol-dispatcher.ts:1428-1432` | No; Serious 2. No-ranker hosts still use auto-detect. |
| Migration 0079 | `persistence-sqlite/src/lib/migrations/index.ts:535-539` | Yes; four nullable columns preserve old rows. |

## Checked and correct

- The five `DecisionCaller` users share the container guard. No guardless send branch remains in that class.
- Status probes keep the approved `POST {}` exception and never name a model. The endpoint key-transport rule is unchanged.
- An at-limit pin reaches the existing limit gate. `force: true` remains effective; an unforced pin is refused without substitution.
- Route-only, mismatched-route, and resume lanes resolve before process start. Unknown routes fail deterministically.
- Reminder formatting preserves six mandatory roster entries within 600 characters and trims only the optional lane tail.
- The last-valid user seed survives an invalid edit. A missing file selects the packaged asset and clears the cache.
- Migration 0079 uses nullable `TEXT` columns and does not rewrite existing outcome values.

Static review only. No tests, builds, Nx commands, Ollama requests, or `ptah_route_decide` calls were run. Uncommitted metric specs were excluded.

## Fix round check

| Finding | Fixed | Note |
| --- | --- | --- |
| Blocking 1 — unguarded failure classification | Yes | `decision-model-failure-classifier.ts:232-287` admits before the POST, returns on a skip, and settles in `finally`. `di/register.ts:337-351` supplies the shared guard. |
| Serious 1 — alias change dropped the reminder | Yes | `host-routing.coordinator.ts:536-552` clears a displaced route and reranks once under the current key. `host-routing.coordinator.ts:489-501` leaves a twice-displaced revision retryable. |
| Serious 2 — spawn calibration used the SDK id | Yes | `protocol-dispatcher.ts:1428-1434` maps the caller through `getSessionTabId` before `rankForSpawn`, matching the route-decide path. |
| Serious 3 — calibration used overall confidence | Yes | `route-decide.service.ts:740-745` takes the minimum of the recorded proposal confidences. Both route writers call it. Reminders use the same rule at `host-routing.coordinator.ts:520-533`. |
| Serious 4 — outcome rows mixed confidence stages | Yes | `lane-completion-outcome.ts:99-100` keeps gate and calibration values separate. The schema, SQLite mapping, and migration 0079 carry `calibrationProposalConfidence`. |
| Moderate 1 — displaced alias end cleared its replacement | Yes | `host-routing.coordinator.ts:185-204` clears only the ended alias when it is not current. Tab-wide cleanup remains for the current session. |

New defects: none found in the scoped fix diff.

Direct System One check: the only production `new SystemOneClient` is inside `DecisionCaller` at `decision-caller.ts:143`. The other model-named `/v1/systemone` POST is the guarded classifier at `decision-model-failure-classifier.ts:234-250`. The endpoint prober still sends only `body: '{}'` at `decision-model.prober.ts:100-103`.

Outcome compatibility: `LaneOutcomeSummary` still selects the old `proposalConfidence` field at `shared/src/lib/types/lane-outcome.types.ts:181-212`. Routing evidence still aggregates that field at `matrix/choice-evidence.ts:205-225`. The new calibration field does not alter ranking evidence.

Final verdict: APPROVED
