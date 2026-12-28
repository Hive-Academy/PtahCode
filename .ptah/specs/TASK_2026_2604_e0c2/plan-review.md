# Plan Review: Delegate-first mode (`TASK_2026_2604_e0c2`)

Reviewed-Run: lane agent id e7bc85ac-5cc4-4cfa-a671-17e8f0261669
Reviewed document: `implementation-plan.md` (320 lines). Method: code reading only. No test, build or database access.

## Verdict: REVISE

The approach is sound: a `PreToolUse` gate in its own file, a cached availability port, and routing through an unpinned `ptah_agent_spawn`.
Four points block implementation: batch 1 enforces nothing, the migration number is already used, the gate refuses the log files that `CLAUDE.md` requires, and a lane that starts and then fails can leave the agent with no way to do the work.

| Severity | Count |
| --- | --- |
| Blocking | 4 |
| Serious | 9 |
| Moderate | 8 |
| Minor | 4 |

Short names: BUILDER = `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts`; CHAT = `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`; SDK = `@anthropic-ai/claude-agent-sdk` 0.3.329, `sdk.d.ts`.

## Blocking

### B1. Batch 1 alone never refuses an edit

- Evidence: plan section 3.3, row 3: "port unbound" means fail open. The port is bound only in batch 2 (`phase-2-libraries.ts`). Batch 1 acceptance test 1 requires a refusal, so it contradicts section 3.3.
- Scenario: batch 1 ships. Every child session over budget is allowed. The agent also gets a "gate stepped aside" notice once per turn, so the only visible effect is noise.
- Change: choose one.
  - (Recommended) Move the port binding and a minimal adapter into batch 1.
  - Or define "port unbound" as "enforce, with the spawn-failure bypass as the exit". Then batch 1 works alone and batch 2 improves it.
- Also: do not send the notice for `unknown` or `unbound`. Log it only.

### B2. Migration 0087 already exists

- Evidence: `libs/backend/persistence-sqlite/src/lib/migrations/0087_task_close_out_learning.ts` exists on this base. The last entry in `migrations/index.ts` is version 104, `0104_knowledge_store`.
- Scenario: the batch 3 write set, file names, test command and acceptance test all use a taken version. A second version 87 collides or is skipped on databases that are already at 104.
- Change: use the next free number, currently 0105. Read it again just before the merge. Name an existing rebuild as the pattern: `0083_review_queue_resteer.ts` or `0094_task_end_retired_reason.ts` (both use `RENAME TO`).

### B3. The gate refuses check logs, commit messages and PR bodies

- Evidence: plan section 2.2 step 2 treats a check command as a non-write only if it has no output redirection. Step 3 counts every `>` to a path, `tee` and `cp`. Section 2.4 exempts only `.ptah/specs/` and `HANDOFF.md`. `CLAUDE.md` ("STRICT: Verification commands") says to write check output to `.ptah/tmp/<name>.log`.
- Scenario: a coordinator runs `npm run verify -- --related -p A > .ptah/tmp/a.log 2>&1` (one shell write), then a lint run with a second log. The second log is a second file, so the gate refuses it. The same happens with `cat > /tmp/pr.md <<EOF` for `gh pr create --body-file`, and with a commit message file. Approved proposal item 3 keeps checks, commits and pull requests allowed.
- Change:
  - Exempt by target, not by command prefix. Exempt `.ptah/tmp/**`, `.ptah/specs/**`, the OS temp directory, and any path outside the session's repository.
  - Count a shell write only when its target resolves inside the repository and is not exempt.
  - Decide what an unparsed target means. For a heuristic first version, allow it and count it in the numbers.
  - Classify each segment of a compound command. `cd X && git commit -m "patch foo"` does not start with `git `, and the text `patch ` matches a write pattern.

### B4. R1 fails when a lane starts and then fails

- Evidence:
  - Section 3.1 opens the gate only when `ptah_agent_spawn` itself fails. That call returns while a lane is still `starting`: `ptah-core-prompt.ts` line 59 says to save the id "even when status is `starting`" and wait for `<agent-lane-completed>`.
  - The failure therefore arrives later. `lane-completion-notifier.service.ts:480-510` queues it or sends it as a peer message.
  - SDK line 10849 states that `UserPromptSubmit` also fires with `source: 'system'` for "peer/channel messages, task notifications, auto-continuation".
  - Section 2.4 item 4 needs a lane spawned "in the current turn", and section 2.5 clears that state on every main-thread `UserPromptSubmit`.
- Scenario: the only installed lane is at 97% of its limit. It counts as available, because `hard-constraints.ts:147-149` excludes only `at-limit`. It starts, then dies on its limit or on a login error. The completion message starts a new turn and clears the "spawned a lane" state, so no repair window opens. The agent is refused, spawns again, and the loop repeats. Each successful start also clears `spawnFailedUntil`. Even when the window opens, it allows only 3 files and 120 lines, which is not "direct work allowed".
- Change:
  - Track lane outcomes per session, not per turn. Feed them from the host's lane terminal event, not from parsed `ptah_agent_read` text.
  - If a lane of this session ends as failed, limited or without changes, open full direct work for that session until a later lane completes with success.
  - A successful start must not clear the bypass. Only a successful completion may.
  - Add an acceptance test: spawn succeeds, the lane fails later, the completion arrives as a new prompt, and the next edit is allowed.

## Serious

### S1. The exit-code test is wrong for Bash

- Evidence: `BashOutput` in `sdk-tools.d.ts:3452` has `stdout`, `stderr` and `interrupted`, but no numeric exit code field (only `returnCodeInterpretation`, a text). `extractExitCode` in `post-tool-use-hook-handler.ts` then returns `null`, and `deriveSuccess` returns `true`. A failure arrives as `PostToolUseFailure`, whose only result fields are `error: string` and `is_interrupt` (SDK 2852-2864).
- Scenario: the plan tests `exitCode !== 0 or success === false`. `null !== 0` is true, so every successful `git commit` opens a repair window of 3 files and 120 lines.
- Change: treat only the `PostToolUseFailure` event as a failure. Ignore `is_interrupt`. Remove the `exitCode` rule. State that `git commit ... | tail` hides the failure, and accept that gap or read the output text.

### S2. A user message in a child tab removes the role

- Evidence: the renderer sends a role only for Command Center tabs (`command-center-persona.ts:16-20`; `message-sender.service.ts:890, 1098, 1363`). In CHAT 4104-4112, a live idle query whose role differs from `params.sessionRole` is interrupted and restarted with the role from `params`, which is `undefined` here.
- Scenario: after batch 1, the user types into an idle child tab. Ptah restarts the query without the gate, and nothing reports it. If the implementer only "generalizes" the check at CHAT 2249-2255, the reply says `sessionRolePending: true` for a role the renderer never asked for.
- Change: for `delegate-first`, the backend owns the role. When `params.sessionRole` is absent, resolve it with `carriedRole()` or from the child registry before the comparison in `autoResumeIfInactive`. Do not restart a query for this role: the gate is a hook and can be switched live. Add tests for an idle child, a busy child and a slash command (CHAT 2590-2598).

### S3. The role is lost after an application restart, on history load and on rewind

- Evidence: `appliedRoles` and `recoveryRoles` are in-memory maps (CHAT 473-477). `chat:resume` uses only `params.sessionRole` (CHAT 3125). Rewind uses `commandCenterSessionRoleFor(rewindTab)` (`chat-view.component.ts:2020`). The plan covers only `startAgentChildSession` and `continueSession`.
- What works: handoff reads `sdkRecord.config.sessionRole` (`session-handoff.service.ts:1011-1025`), and watchdog recovery reads `recoveryRoles` (CHAT 3840).
- Scenario: Ptah restarts, the user reopens a child, and the child is not gated.
- Change: add a table of every entry path (start, continue, resume, recovery, handoff, succession, fork, rewind) with the role source for each. Derive child status from the persisted child record.

### S4. Batch 4 omits the files that accept the new role

- Evidence: `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.ts:83, 131, 204` has `z.literal('command-center')`, and its spec (line 141) checks that other values are rejected. `session-rpc-rewind-persona.spec.ts:71` expects `Invalid sessionRole` for another value. None of these files is in a write set.
- Scenario: the first message in a delegate-first tab fails validation, so the chat cannot be used.
- Also missing or wrong in batch 4:
  - `chat-rpc.handler.ts` does not exist at the given path. The file is `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts`.
  - A new RPC method also needs `libs/shared/src/lib/types/rpc.types.ts` (1323 and 4006 for `chat:continue`), `host-source-registry.baseline.ts:43` and `remote-capability-registry.ts:342`.
  - `command-center-persona.ts` and `chat-view.component.ts` are not listed.
- Change: add these files. Put the schema change in batch 1, together with the type change.

### S5. "Task folder" and "git directory" are tied to the wrong root

- Evidence: a child has two roots. `launchSdkSession` gets `workspaceId: workspaceRoot` and `projectPath: worktreePath` (CHAT `startAgentChildSession`). The plan says `<workspaceRoot>/.ptah/specs/` and does not say which root. `BaseHookInput` carries the current `cwd` (SDK 196).
- Scenarios:
  - If the implementer uses the workspace root, a child's own task documents in its worktree are refused.
  - A normal opt-in chat starts in the main checkout and creates `.claude-worktrees/x`, as `CLAUDE.md` requires. Its task documents are outside `<workspaceRoot>/.ptah/specs/`, so they are refused. The git directory found "once at session start" is the main checkout, so a merge conflict in the worktree is not detected.
  - `HANDOFF.md` is exempt only at `<cwd>`. The real location is the task folder or the worktree root (`session-child-succession.ts:16-25`), which can also be a task folder outside `.ptah/specs`.
- Change: resolve the repository root and git directory from the target file's own path, with a small cache per root. Use `sessionChildHandoffPath` semantics for the handoff file.

### S6. "Per turn" does not match how these sessions run

- Evidence: section 2.5 resets on every main-thread `UserPromptSubmit`. SDK 10849 shows that task notifications and peer messages fire it too.
- Scenarios:
  - Too strict: a child gets one prompt and can work for hours in one turn. It has 2 edit calls for the whole task.
  - Too loose: each background task or lane completion gives a new budget, so an agent can edit by hand in small steps.
  - The repair window for a failed hook or lane closes when an unrelated notification arrives.
- Change: reset the budget only on `source: 'user'`. The field can be absent ("Payloads may omit it"), so define that case. For other sources, keep the count and keep an open repair window. Add a refill rule, such as one small edit after each completed lane or successful commit.

### S7. Normal follow-up work after a lane has no exit

- Evidence: section 2.4 item 4 opens a window only for a failed lane or for a failing `jest`, `vitest`, `tsc` or `eslint` command.
- Blocked cases:
  - The lane reports success and the coordinator finds a small defect in two files.
  - `npm run verify` or `node scripts/verify.mjs` fails. This is the command a coordinator must use, and it is not in the list.
  - `ptah_run_check` fails.
  - A background `git push` fails in the pre-push hook. The Bash call returned success when it moved to the background.
  - PR review comments or CI failures need small changes in several files.
- Change: after a lane of this session completes with any result, allow one bounded fix window (3 files, 120 lines) per lane. This single rule covers most of the cases above and replaces the failure detection. Add `npm run verify`, `scripts/verify.mjs`, `nx` and `ptah_run_check` if you keep the detection.

### S8. Cached availability has no source for two of its inputs

- Evidence:
  - `peekOwnerSnapshot(target)` needs a `PlanOwnerTarget` per lane. Owner discovery is asynchronous (`plan-limit-owner-discovery.service.ts:269`, `discoverTargets`), and the plan does not say who caches the targets.
  - Health comes from lane outcome rows through `applyLaneHealth` (`recent-limit.ts:88-104`). There is no "cached health breaker summary" to read.
  - `PLAN_USAGE_CACHE_TTL_MS` is 30 s, and `servesCached` (`plan-usage.service.ts:432-440`) rejects a reading that a newer read put in doubt. A raw `cache.get` skips that check.
- Scenario: the adapter reports `available` from a doubtful reading, or it cannot name the owner and reports `unknown` all the time, which switches the gate off.
- Change: do the whole computation in the background and store only the final snapshot. Call the existing `LaneLimitLookupService.lookup` for the rows, because it already handles owners, deadlines and doubt. The hook reads one field. Then `PlanUsageService` and `CliDetectionService` need no change. State that a lane with `unknown` limits counts as available, and why.

### S9. Easy ways around the gate

| Way | Why it works in the plan |
| --- | --- |
| Call `ptah_agent_spawn` with invalid arguments | Any spawn error opens direct work for 5 minutes. Argument errors return an error result (`protocol-dispatcher.ts:1439`). |
| Start one lane more than the limit | `AgentCapacityError` (`agent-process-manager.service.ts:814-821`) is a failed spawn. Section 3.1 says a full set of own lanes is not "no lane", but the next sentence opens the gate. |
| `python3 - <<'EOF'`, or write a script and run it | The classifier looks only at `-e` and `-c`. |
| `git apply`, `npx prettier --write`, `eslint --fix` | `git ` is always allowed, and the others match no write pattern. |
| `git merge --no-commit` | `MERGE_HEAD` stays, so edits have no limit. |
| Built-in `Agent` with write tools | Not blocked. The plan accepts and records this. |

- Change: classify spawn errors by cause. Open the gate only for `at-limit`, `ranking-unavailable`, `unknown-lane` and process start failures. Do not open it for argument errors, a policy refusal or this session's own capacity. During a merge, allow only the files that git lists as unmerged when that list is cheap to read, or accept the gap in writing. Add `python - <<` and `git apply` to the classifier. The subagent route is the easiest one, so the refusal text should say that an `Agent` run is not a substitute.

## Moderate

- **M1. Hook order is not what the plan says.** The bundled CLI text states "hooks run in parallel", in a note on output rewrites. Section 4 item 6 claims that placing the gate after `pausedToolGate` stops later gates from running. If `PreToolUse` hooks also run together, a call refused by another gate or by the user still holds a reservation. Change: do not rely on order. Release open reservations when no `PostToolUse` arrives before the turn ends, and test a call that another gate denies.
- **M2. Say how the notice is returned.** `additionalContext` without `permissionDecision` is correct (SDK 2962-2968; the knowledge gate does this). An explicit `allow` could skip the user's permission prompt. Write this rule into the plan and test it.
- **M3. PR #2000 is larger than section 9 says.** It also changes CHAT, `agent-sdk/src/index.ts` and `cli-agent-runtime/src/index.ts`. The first two are in batch 1 and the third is in batch 2. CHAT is the riskiest overlap. Change: correct the table, and land after #2000 or rebase on it.
- **M4. The two new registries have no owner.** `DelegateFirstOverrideRegistry` and `DelegateFirstEventCallbackRegistry` belong to `agent-sdk`, but batches 3 and 4 list no `agent-sdk` file. Change: assign both, their tokens and their exports to batch 1 by name.
- **M5. "Delegated vs. by hand" compares different units.** One lane run can equal 50 edits. Direct edits would also be counted in chats without the mode. Change: show "lane runs" and "direct edits" as two separate numbers, not as a ratio.
- **M6. Test commands break the repository rules.** They run `npx jest <path>` without `--config`, `--runInBand`, `--coverage=false` and `--runTestsByPath`, which `CLAUDE.md` requires for lanes, and they do not take the verify lock (`node scripts/verify.mjs --exec --task <name> -- ...`). Batch 3 changes a shared type and omits the fixture in `routing-evidence-rpc.handlers.spec.ts:266`. Batch 4 needs an Electron visual check in both themes, not a browser page.
- **M7. The refusal text offers a switch that does not exist until batch 4.** Batches 1 to 3 ship a block with no per-chat exit in the interface. Change: ship a minimal Hands-on switch with the gate, or remove that sentence until batch 4.
- **M8. The effect of `spawnRoutingPolicy` is not covered.** With the policy `off`, an unpinned spawn returns `native-fallback` (`spawn-route-resolver.ts:745`), so a refused edit does not reach the router. Change: add this row to the section 5 table.

## Minor

- `REVERT_HEAD` and a conflicted `git stash pop` are not in the conflict list.
- Assumption 2 discusses a VS Code host. `apps/` has no VS Code extension host, so delete the assumption.
- State kept in the `build()` closure is lost on resume and restart, so `spawnFailedUntil` is lost too. Say so in the plan, or key it by session.
- The contract text says "unless one bounded edit is allowed" (`session-child-contract.ts:50-51`). Give the child the real numbers. That file is in PR #2000, so do it as a follow-up.

## Session traces

| Session | Result under the plan |
| --- | --- |
| Coordinator child, task documents | Allowed if the root is the worktree; refused if it is the workspace root (S5) |
| Coordinator child, check logs, PR body, commit message file | Second write refused (B3) |
| `git worktree add`, `git commit -m`, `gh pr create` inline | Allowed when the command starts with `git` or `gh`; `cd X && git ...` can be misread (B3) |
| Merge of `main` with conflicts | Allowed in the session's own worktree; not in another worktree (S5). Test fixes after the merge commit are not covered (S7) |
| Failed commit hook, foreground | Window opens. It also opens after a successful commit (S1) |
| Failed pre-push hook, background | No window (S7) |
| Review or CI fixes in several files | Refused; must use a lane (S7) |
| Lane finished with a small defect | One file, 2 calls, 40 lines if the budget is unused; otherwise refused (S7) |
| Docs-only task outside `.ptah/specs` | A second file or more than 40 lines goes to a lane. Acceptable if intended, but the plan should say it |
| Parallel edit calls in one message | Reservations handle this correctly; a call denied elsewhere leaks its reservation (M1) |
| After automatic compaction | Same query and closure, so the count stays |
| After resume or restart | Count resets; the role can be lost (S2, S3) |
| Session in another workspace or worktree | Wrong root for exemptions and conflicts (S5) |

## Batches

- Write sets: no file appears in two listed sets. Complete sets would differ (B2, S4, M4).
- Independence: batch 1 is not useful alone (B1). Batch 3 needs events that batch 1 must emit. Batch 4 needs batch 1 registries and batch 3 count fields.
- Suggested split:
  1. Gate, role and schema, port, background availability snapshot, Electron binding, per-session lane outcomes, and the global child setting as the off switch.
  2. Hands-on switch and settings interface.
  3. Numbers and migration.

## What to cut

- `getCachedDetections()` and `peekOwnerSnapshot()`: replace them with one stored snapshot (S8).
- The separate failure detectors for lane results and check commands: replace them with one bounded window per completed lane (S7).
- The `gate-bypass-unavailable` event kind. A log line is enough for the first version. Keep `direct-edit` and `delegate-refusal`.
- Special line accounting for `ptah_json_validate`. Count it as one edit.
- The second pill beside the autopilot popover. One control is enough.

## What is missing

- A table of role sources for every session entry path (S3).
- Lane failure after a successful start (B4).
- Behaviour when the user or a policy denies the `ptah_agent_spawn` permission request. The agent then has no lane and no direct edit. Treat it like a failed spawn.
- An off switch that works for sessions that are already running, not only at session start.
- A test that runs the classifier over the real commands in `CLAUDE.md`.

## Facts verified as correct

- Command Center gate shape and its main-thread test: `command-center-tools.ts:40-73`.
- Gate array order in BUILDER 1885-1893, and `commandCenter` wiring at 1851. See M1 for what the order means.
- New BUILDER constructor parameters must be last and optional.
- `startAgentChildSession` passes no `sessionRole` today. Nested children are refused with `depth-exceeded` (`session-spawner.service.ts:718-725`).
- Handoff carries the role.
- Codex and provider-session chats strip `sessionRole` and do not reject it (`codex-chat-profile-options.ts:26-27`, `provider-session-chat-options.ts:50`). A default role does not break those starts.
- `PreToolUse` output can carry `additionalContext` with or without a decision (SDK 2962-2968).
- `agent_id` is present only inside a subagent (SDK 202-205).
- `spawnRoutingPolicy` defaults to `enforce` (`file-settings-keys.ts:410`). An unpinned spawn is ranked, and `ranking-unavailable` is a refusal.
- `detectionCache` and the plan-usage `cache` are private and in memory. `snapshotFor` is called synchronously (`plan-owner-read.ts:214`).
- `cli-agent-runtime` and `lane-outcomes` import `agent-sdk`, so a port in `agent-sdk` is the correct direction. `deriveLaneHealth` is in `shared`.
- The `routing_bypass_events` CHECK and both indexes are as described (`0086_routing_bypass_events.ts`). A rebuild is needed for new kinds.
- The 60-call notice only advises (`session-budget.service.ts:105-108`).

## Facts not verified

- That an MCP result with `isError: true` reaches the hooks as `PostToolUseFailure`. The CLI binary has an `McpToolCallError` class, which suggests it, but I did not run it. If it arrives as `PostToolUse`, `deriveSuccess` misses it, because it reads `is_error` and not `isError`. The spawn-failure bypass depends on this. Confirm it with a short probe before coding.
- That a failing Bash command always arrives as `PostToolUseFailure`, including after a pipe or a timeout. The same probe can show it.
- That `PreToolUse` hooks run in parallel in this SDK version. The text I found concerns output rewrites.
- Whether a queued peer message that arrives during a running turn fires `UserPromptSubmit` at once or at the next turn.
- Fork behaviour for `sessionRole`. I did not trace it.
- Whether another open branch already uses migration 0105. A scan of local and remote branches found none.
