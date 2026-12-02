Verdict: REQUEST_CHANGES

| Severity | File:line | Evidence | Fix |
| --- | --- | --- | --- |
| major | `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:406` | Gate 0.1 budgets from a single pre-flight pointer. A material scope change can start pre-flight B while A is still running because the guard at line 642 checks only the current revision. Line 669 replaces A with B and line 704 clears the pointer when B settles. If approval arrives after B settles, Gate 0.1 receives budget 1 while A still owns work. The old request can still dispatch after approval because opening the decision-model caller is asynchronous (`route-decide.service.ts:407`). Reset also clears the pointer at line 841 without settling the old request. This breaks the trigger-time spend contract in 3.17 and the plan's round-2 scheduling requirements. | Track physical pre-flight work per tab through settlement independently of revision and configuration bookkeeping. Snapshot whether any such work is outstanding when admitting a gate. Add a deferred two-pre-flight test in which B settles first and an approval still gets budget 0, plus a reset case. |
| major | `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:306` | T2 supplies its own containment base if the tab has no known workspace root. User-turn admission does not provide a cwd, and the normal session cwd is learned at turn end (line 506). Pre-flight labels can be available during that first turn. An attributable task update with a different `worktreePath` during that interval seeds `state.workspaceRoot` from the mutation and then passes its own root check at line 370. The documented root-mismatch contract and R2-6 require the session's root as the containment base. The regression fixture seeds a known session cwd before simulating the mutation. | Obtain and store a host-known session cwd at turn admission, or defer or discard T2 when the session cwd is unknown. Keep the task mutation root as a separate input. Test a mismatched worktree update before the first turn-ended event. |
| minor | `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:362` | The T2 comparison accepts two names for the same canonical root, but the carrier path is constructed under `trigger.root`. With a symlink or junction alias that is lexically separate from the session root, `sameCanonicalRoot` succeeds and the plan is then rejected by the lexical check in `gate01-plan.ts:135–137`. The current same-root control uses the same path spelling. | After validating root equality, construct the carrier path from the session root. Add a canonical-alias same-root control alongside the different-root fixture. |

## R2 rows checked

| Row | Result | Evidence |
| --- | --- | --- |
| R2-1 | Pass | The HTTP handler strips body-supplied caller identity and supplies the credential binding. `laneAttributionSession` uses the matching privileged lane agent ID for both the spawn pipeline and audit. The HTTP fixture uses a generated lane URL and checks attribution to the lane. |
| R2-2 | Pass | Electron binds the audit ports immediately after SQLite registration in phase 2. Container setup starts lane outcomes after phase 2. `routing-bypass-composition.spec.ts:29` checks the call order and exercises port resolution and subscriptions with and without SQLite. |
| R2-3 | Pass | Main's 0083 review-queue migration stays in place, followed by 0084 for nullable lane-outcome route identity and 0085 for bypass events. `0085_routing_bypass_events.spec.ts:48` upgrades from main's schema, preserves an existing outcome, reopens with the full bundle and no audit services, and exercises the downgrade refusal. Behavior rollback must retain both new migrations and index entries. This check covers databases on main's lineage. |
| R2-4 | Changes required | The runner holds its physical Gate 0.1 slot through reset and settlement, and its deferred-read fixtures cover pending promotion and invalid/duplicate controls. The coordinator's trigger-time pre-flight snapshot still loses track of outstanding work across revisions and resets, as detailed above. |
| R2-5 | Pass | `TaskWriterService` serializes by canonical carrier through commit and returns locked prior and committed statuses. The MCP namespace emits T2 only for the committed transition. The two-writer fixture and documented external-edit limit match the requirement. |
| R2-6 | Changes required | `resolveSpecFile` checks canonical specs containment before resolving the target, with linked-specs and linked-task fixtures. T2 can select its own base before the session cwd is known and rejects a valid canonical alias after accepting it. |
| R2-7 | Pass | `spawn-bypass-audit.ts` keys policy refusals by caller session and explicit idempotency key, with fresh IDs for forced and unkeyed refusals. The transport fixture covers fresh clients, changed RPC IDs, key reuse and force. |
| R2-8 | Pass | The write queue retains events on saturation and latches degradation. Invalid events, write failures and in-scope assembly failures increment the dropped count. `routing-evidence-rpc.handlers.spec.ts:246` verifies saturation with zero drops and surfaces a subsequent drop through the RPC. |
| R2-9 | Pass | The implementation-plan matrix lists platform-cli and cli-engine for B5 and cli-engine for B6. Renderer scope is conditional on displaying the bypass DTO. The platform-cli compatibility and cli-engine boot fixtures cover the shared-host seams. |

## Verification

Reviewed PR #1615 at `f036be20a4` against its merge base with `origin/main`, excluding `.ptah` from the source comparison. Compared B1–B6 with the prior reviews and their recorded resolutions. Checked the dispatchers and recorder, the migration renumber, and the named CI fixes, including the filename constants, temporary fixtures, resume fake and degradation-audit annotations. The findings are from source inspection. I used the supplied green CI result and did not rerun checks.

## Orchestrator resolution

All three findings were fixed by the codex lane 08e04950 (`b6-fix-report.md`) and reviewed on
the Claude side by the coordinator:

- **Major, pre-flight budget (R2-4, 3.17):** `outstandingPreflights` tracks each physical
  pre-flight promise per tab until it settles, independent of revision, reset and eviction.
  Gate admission budgets 0 while any is outstanding. The map entry is deleted when its set
  empties, so it stays bounded. `settle` still compares against the same chained promise stored
  in `inFlight`. Tests: "keeps Gate 0.1 at budget zero while an older pre-flight is outstanding
  when newer pre-flight settles first" and "... when configuration resets".
- **Major, T2 root seeding (R2-6):** T2 no longer seeds `state.workspaceRoot`. It is discarded as
  `root-unknown` while the session cwd is unknown. The root is captured synchronously at
  admission. Test: "discards a T2 transition from another worktree before the first turn ends
  and accepts a canonical session root alias".
- **Minor, alias:** the carrier path is built from the session root after the canonical
  equality check. A junction alias of the session root is accepted (same tests).

Verification: rpc-handlers host-routing specs 6 suites / 97 tests pass (re-run by the
coordinator); rpc-handlers tsc lib/spec pass; eslint 0 errors (max-lines warning only);
degradation audit exit 0; task-specs contract guard 178/178.
