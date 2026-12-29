Reviewed-Run: a654fbae-6d0b-411c-bb8a-44ee289bb546

# Plan Review 2: Delegate-first mode (`TASK_2026_2604_e0c2`)

## Verdict: APPROVED (round 2; round 1 was REVISE)

The text up to "Round 2" is the round 1 review. Its plan line numbers are those of the older plan.

0 Blocking, 3 Serious, 9 Minor. The design and the wiring points are sound, and no state leaves the agent without a way to work.
The three Serious items are local rule changes in batches 1.3, 1.4, 1.6 and 1.9. No batch must be redesigned.

Method: code reading only. No build, test or database access. "Plan N" is a line of `implementation-plan.md`.
Short names are those of the plan; RECORDER = `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts`.

## First review: status

| ID | Status | Note |
| --- | --- | --- |
| B1 | Closed | The port is bound in pull request 1 (batch 1.9). `unknown` gives a debug log and no notice. |
| B2 | Closed | 0105, checked again before the merge (plan 439). |
| B3 | Closed | Exemption by target and by segment; 19 test commands. |
| B4 | Closed | `LANE_ENDED` from the notifier; a start never closes OPEN; the acceptance test exists (plan 338). |
| S1 | Closed | Only `PostToolUseFailure` is a failure (D20). |
| S2 | Closed | `params.sessionRole` stays `undefined`, so no query restarts (D18). |
| S3 | Open in part | An own record in `STATE_STORAGE` is valid. The priority of tab record and session record is not defined: N3. |
| S4 | Closed by decision | The role never crosses the RPC, so a closed schema is correct. |
| S5 | Closed | Root from the target file; `HANDOFF.md` by name; conflict markers. |
| S6 | Closed | Host event (D19). |
| S7 | Closed | One window for each lane (D13). See M1 for a double count. |
| S8 | Open in part | The lookup and its owner are correct. The reading becomes stale in normal use: N1. |
| S9 | Closed | Causes are classified (D15). Unparsed writes are only counted (D16). |

## New findings

### Blocking

None.

### Serious

**N1. A quiet coordinator gets unlimited direct edits, because the snapshot expires.**
- Evidence: a snapshot older than 15 minutes reads as `unknown`, and `unknown` allows the edit (plan 68, 111). A refresh starts only in `read()`, `begin`, LANE_ENDED and SPAWN_FAILED (plan 113). `read()` runs only at check 5, after the non-write and exempt calls have returned (plan 68).
- Scenario: a child works alone for hours. It reads, runs checks and waits for a lane for 20 minutes. Its next `Write` has 600 lines. The snapshot is stale, so the write is allowed, uses no budget, and leaves only a debug log. The same happens after each quiet period. This is the normal rhythm of a coordinator, not an edge case.
- Change (plan 68, 113; batch 1.4): call `service.availability()` for **every** main-thread `PreToolUse` call of an active session, before check 2. It returns at once and starts at most one background refresh.
- Change (plan 111; batch 1.9): keep the last finished value while a refresh runs. For a value older than 15 minutes, the hook waits for the running refresh for at most 2 s, and only then uses `unknown`.
- Tests: tool calls without edits keep the snapshot fresh; the first large edit after 20 idle minutes is refused when a lane is available.

**N2. An unproven lane gets credit for files that another lane or the coordinator changed.**
- Evidence: `filesChanged` is the difference between two snapshots of the whole worktree (`worktree-change-tracker.ts:267-305`), not the writes of one lane. The recorder already knows about shared worktrees: `active-worktree-registry.ts:61-63` sets `overlapped`, and RECORDER 246 returns it. The contract of batch 1.6 passes only `filesChanged` (plan 239). Plan 48 then treats 1 or more files as success, which is the exit from OPEN (plan 45).
- Scenario 1: lanes A and B run in one worktree without declared deliverables. A reads some files, prints a refusal and exits 0: verdict `unverified` (NOTIFIER 1411), tool calls above 0. B writes 5 files. A gets `filesChanged: 5` and counts as success. This breaks D21.
- Scenario 2: lane C failed, so the state is OPEN and the coordinator writes the change directly. Unproven lane A ends and gets the coordinator's own files. The gate closes in the middle of the direct work, although no lane has succeeded.
- Change (batch 1.6): call `onChanges(null)` when `overlapped === true` and `filesChanged` is not 0. A 0 is still reliable.
- Change (plan 48; batches 1.1 and 1.3): from LANE_CHANGES, let 1 or more files close OPEN only when the session has settled no direct edit since the lane started. `AgentProcessInfo.startedAt` is available; add it to `LaneRunFacts`.
- Tests: both scenarios.

**N3. Tab record and session record can name different sessions, and the plan does not say which one wins.**
- Evidence: the record is keyed by tab id and the SDK id is an alias (plan 13). On resume, the record comes from storage by SDK id (plan 21). The resolve event also fires on resume, with the same tab id and a different `realSessionId`, without `previousSessionId` and without `isNewSession` (`sdk-agent-adapter.ts:1956-1960`; the new-chat path at 2160 sets `isNewSession: true`). The existing recorder already handles a tab that changes its session: it clears the tab (`user-lane-submission-recorder.ts:54-64, 107-116`). I did not trace which interface action causes it.
- Scenario: tab T holds child session A. The user resumes normal chat B in T. The alias rule attaches B to the record of A, so B is gated as a child, and the saved record of B is overwritten with `kind: 'child'`. In the opposite order, a child runs without the gate.
- Change (section 1; batch 1.3). For a resolve event `{ tabId, realSessionId }`:
  - `isNewSession: true`, or `previousSessionId` equals the session id of the tab record: keep the tab record and move the alias.
  - Else, if the tab record already has another session id: detach it from the tab. Use the stored record of `realSessionId`; if there is none, the session is not gated.
  - A lookup with both ids prefers the session id.
- Tests: child A then chat B in one tab, and the opposite order; the stored record of each session is unchanged.

### Minor

- **M1. One unproven lane can give two windows.** LANE_ENDED `unproven` adds a window (plan 47). LANE_CHANGES with 1 or more files "counts as success", and success adds "one more window" (plan 45, 48). D13 allows one for each lane. Change plan 48: this event adds no window. Add a test with one unproven lane that changed files and exactly one window.
- **M2. LANE_CHANGES is lost when the parent reads the lane during `buildSignal`.** The plan puts `noteLaneEnded` before the check at NOTIFIER 619 for this reason, but `enqueueLaneCompletionOutcome`, which carries `onChanges`, is after it (634). An unproven lane with 0 files then never opens the gate. The agent still has its repair window. Either list this under section 11, or read the count apart from the outcome row.
- **M3. A review lane closes OPEN.** A `delivered` review, research or plan lane counts as success (plan 62). `CLAUDE.md` requires a review before the push, so after a failed implementation lane the review itself closes direct work, although it shows nothing about implementation lanes. There is no dead end, because the next failed lane opens the gate again. Proposed: a text lane gives its window and leaves OPEN unchanged.
- **M4. The restart text promises an event that does not come.** Plan 80 says that a lane restored after a restart finds its record. `signalLaneCompletion` has four callers (APM 916, 3840, 3888, 4608) and none is a restore path, so a lane that ended with the old process gives no LANE_ENDED, no window and no OPEN. The agent has a fresh small edit and can start a lane, so it is not stuck. Remove the sentence, or give a record loaded from storage one repair window.
- **M5. The conflict set is not cleared by all ways to finish.** `git merge --continue` and `git rebase --continue` are not `git commit`, so COMMIT_OK does not fire and those files stay exempt. Clear the set for these commands also. State that conflicts without markers (modify/delete, binary) and follow-up errors in other files use the normal budget.
- **M6. The repository's own commit form is not in the test table.** Add `git add a.ts && git commit -m "$(cat <<'EOF' ... Co-Authored-By: X <a@b.c> ... EOF\n)"` with the result "no write, commit `plain`". It has a heredoc inside a quoted substitution and a `>` in the text. Also add `git -C <path> commit`.
- **M7. "Covers all paths of user messages" is too strong.** Ptah CLI chats call `noteChat` (`chat-ptah-cli.service.ts:171, 298`) but return before `begin` (CHAT 1393-1406), so they never have a record. Gateway chats start through the adapter (`gateway-chat-bridge.ts:896-951`) and do not use the recorder. Add both to "Who is never gated". If a gateway message can continue a gated session, say that it does not reset the small edit.
- **M8. A refused send resets the small edit.** `record()` runs before the send (CHAT 2713) and returns `undo()` for a failed one. The gate reset has no undo. The effect is one extra small edit: add it to section 11.
- **M9. Parallel batches type-check each other's files.** `ts $VT` and `ts $RH` compile `cli-agent-runtime` and `agent-sdk` sources through path mappings. Batches 1.7, 1.8 and 1.10 run in parallel, and 1.6 runs with 1.1 to 1.5. A half-written sibling gives a false failure, and `CLAUDE.md` forbids a check of a project while a lane edits it. Lanes in parallel run their focused tests; the coordinator runs `ts` when the group is finished.

## Wiring claims of pull request 1

| Claim | Result |
| --- | --- |
| Verdict exists at NOTIFIER 598 | True. `buildSignal` (595) sets `signal.verdict` (1292) before the parent is resolved. The check that returns early is at 619. |
| Earlier `skipAcknowledged` in `signal()` | No loss found. The three exit and stop paths set the status and call the notifier without an `await` between them. During a pending parent adoption the call is delayed, so a read can win; this is rare. |
| `parentSessionId` can be resolved | True. It is a tab id or an SDK id; `forwardTarget` names the successor after a handoff. The service must know both ids: N3. |
| User messages | `chat:start` (1463), slash command (2565), native dispatch (2527) and live or queued send (2713) are covered. `origin: 'generated'` is excluded. |
| First task message of a child | Not recorded, and not necessary: `startAgentChildSession` (1753-1812) has no `noteChat`, and `begin` gives a fresh state. |
| `ptah_session_send` of a parent | Not recorded. `continueSession` has one production caller, the RPC handler (`chat-rpc.handlers.ts:330`). This agrees with D14 and D19. |
| BUILDER 1748 and 1885 | True. The final callback is set at 1748 and `hooks.PreToolUse` at 1885. The hooks object exists before both later appends. |
| `HttpMcpServerService` constructor | True. Optional parameters are the pattern there; `ptahAPI` is built at 263, and the handler dependencies start near 341. |
| `agent.limits` options | True. `AgentLimitsOptions` adds `includeLocalEvidence` to the lookup options (`agent-limit-evidence.types.ts:109`); the rest passes to the lookup. `limits` is optional in the type, so the store must handle its absence. |
| Electron DI order | True for the notifier (lazy) and the MCP server (constructed at start). `registerSdkServices` is in phase 2 and the MCP server in phase 3. |
| Jest config names | True. All six libraries and `apps/ptah-electron` have `jest.config.ts`. |

## State machine walks

| Case | Result |
| --- | --- |
| Child with one task, alone for hours | Can always work: small edit, commit refill, lanes, windows. The gate is wrongly open after idle periods (N1). |
| Two lanes, failure then success | OPEN, then REPAIR with one window. The failed part goes to a new lane; another failure opens the gate again. Correct under D13. |
| Two lanes, success then failure | REPAIR, then OPEN. Correct. |
| The same pair in one worktree without deliverables | Wrong result possible (N2). |
| Merge from main with conflicts | Files with markers are exempt, also after the first marker is removed. See M5. |
| Review lane that delivers | One window, but it closes OPEN (M3). |
| App restart in the middle of a lane | `kind` is kept, counters are fresh, no lane event (M4). Not stuck. |

## Batches 1.1 to 1.10

- The write sets are disjoint. `DelegateFirstService`, DISPATCHER and `http-mcp-server.service.ts` each have one owner batch.
- The order follows the imports. `cli-agent-runtime`, `vscode-lm-tools` and `rpc-handlers` already import `agent-sdk`; `agent-sdk` imports none of them and not `lane-outcomes`. No new cycle in pull request 1, or in pull request 3 when `lane-outcomes` imports the classifier.
- N1 to N3 stay inside the existing write sets.
- Pull request 2, batch 2.7: when the default becomes `true`, decide if the two settings join the settings export list (`settings-export.types.ts:90` has `spawnRoutingPolicy`).

## Not verified

- Real hook behavior beyond the probe in D19 and D20.
- If each lane adapter reports tool calls. An adapter that reports none gives `toolCalls === 0` and opens the gate for an unproven lane (plan 65); this fails open.
- The state of pull request 2000 and of the newer `origin/main`.

## Round 2

Verdict: **APPROVED**. Scope: only the corrections for N1 to N3 and M1 to M9 (D23), read in the edited `implementation-plan.md` (488 lines). 0 Blocking, 0 Serious. Six text fixes follow; they do not block approval.

| Finding | Status | Evidence in the plan |
| --- | --- | --- |
| N1 | Closed | Check 1 calls `availability()` for every tool call; check 5 waits at most 2 s; `whenFresh` is in the contracts of 1.1, 1.3 and 1.9; tests in 1.4 and 1.9. `read()` returns `unknown` after 15 minutes and `whenFresh` gives the refreshed value, so the two agree. |
| N2 | Closed | 1.6 gives `null` for an overlapped run with files; LANE_CHANGES closes OPEN only without a direct edit since `startedAt`; EDIT_DONE carries `at` and is also sent in OPEN. See T5. |
| N3 | Closed | Resolve rules in section 1; both orders are tested in 1.3. See T3. |
| M1 | Closed | LANE_CHANGES never adds a window; test in 1.1. |
| M2 | Closed | Accepted gap 12. |
| M3 | Closed | Result `text` in the event table, the lane-result table, `LaneEndResult` and the tests. |
| M4 | Closed | The sentence is replaced; it agrees with the "What survives" table and gap 11. |
| M5 | Closed | `finishesConflict` in 1.2; the set is cleared in the hooks; test in 1.4. See T2. |
| M6 | Closed | Commands 20 and 21; the test count is 21. |
| M7 | Closed | "Who is never gated" and the text of 1.10. |
| M8 | Closed | Accepted gap 13. |
| M9 | Closed | `ts` rule in section 8. See T4. |

Text fixes:

- **T1**, event table, LANE_ENDED success. LANE_CHANGES can now also close OPEN. Replace `The only exit from OPEN` with `Closes OPEN; the only other exit is LANE_CHANGES`.
- **T2**, batch 1.4 acceptance. Replace `a conflict file stays exempt until COMMIT_OK` with `a conflict file stays exempt until COMMIT_OK or a successful --continue or --abort`.
- **T3**, section 1, last resolve rule. Replace `A lookup with both ids prefers the session id.` with `A lookup with both ids uses the session id first. It uses the tab record only when that record has no session id or has the same one.` Without this, a call before the resolve event can still reach the record of the old session.
- **T4**, section 8. The subject of "They" is now the coordinator. Replace `They do not run ` with `Lanes do not run `.
- **T5**, event table, LANE_CHANGES. `LaneChangesEvent` has no `toolCalls`, so `laneChangesResult` cannot tell an unproven lane from an `unverified` lane with 0 tool calls. Replace `Unproven lane only.` with `Only for verdict` followed by `` `unverified` `` and `, not a text lane (also with 0 tool calls: real changed files are proof of work).`
- **T6**, section 11, new item 14: `Edits by a built-in subagent do not count as direct edits, so they can give an unproven lane credit for changed files and close OPEN.`

The batch write sets did not change and stay disjoint. The order of the batches still fits the contracts.
