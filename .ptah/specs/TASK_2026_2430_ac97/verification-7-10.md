# Verification of #1734 items 7-10 (against current code)

Read-only check. Nothing was run. Paths are relative to the worktree root.

## 7. Verdict marker needs an exact line

**Status: OPEN**

**Evidence**
- `libs/backend/cron-scheduler/src/lib/job-runner.ts:193` builds `new Set(text.split(/\r?\n/).map(trim))`.
- `job-runner.ts:199` accepts a marker only if `lines.has(output.marker)`. `PREP-DONE: 13/13 scheduled` is not in the set, so the marker is reported missing.
- `libs/backend/cron-scheduler/src/lib/output-schema.ts:22-31` restricts the marker to one line with no outer whitespace. Its comment says lines are trimmed before the whole-line match.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts`:
  - The create description is at 219-231 and the update description at 232-240. Neither mentions `requiredOutputs`.
  - The `requiredOutputs` field (122, 141) has no `.describe()`.
  - `requiredOutputsSchema` is imported from `@ptah-extension/cron-scheduler`, so the semantics are documented nowhere.

**What is missing**
- A prefix match.
- Any documentation of the rule.

**Recommended fix**
1. In `verifyOutputs` (`job-runner.ts:188-204`), replace `lines.has(marker)` with a helper `lineMatchesMarker(line, marker)`. Keep the `lines` array instead of a Set.
   - Rule: `line === marker`, or `line.startsWith(marker)` and the next char is whitespace or `:`.
   - End of line is already covered by the equality case.
   - A line such as `PREP-DONEXYZ` must not match.
2. In `output-schema.ts`, add `.describe(...)` to the `verdict` object and `marker` field. Say that a result line passes if it starts with the marker and is followed by end of line, whitespace or `:`, and that outer whitespace is not allowed in the marker. Also describe `file` (a non-empty file under the workspace, modified during the run).
   - zod descriptions flow into the MCP `inputSchema` through `inputSchemaOf` (`cron.tools.ts:190`).
3. Add one sentence about `requiredOutputs` to the `CRON_CREATE_TOOL_NAME` and `CRON_UPDATE_TOOL_NAME` descriptions (`cron.tools.ts:219-240`).
   - The update description also does not list `requiredOutputs` among the fields it changes.
4. Check the two sites that call `verifyOutputs`: `job-runner.ts:441` (handler jobs) and `job-runner.ts:612` (prompt jobs).

**Tests to extend**
- `libs/backend/cron-scheduler/src/lib/job-runner.spec.ts`:
  - The verdict cases around lines 519-560 use marker `PASS`. Add: `PASS: 13/13` passes, `PASS 13` passes, `PASSED` fails, and `xPASS` fails.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts`:
  - It has a per-tool token ceiling (`ptah_cron_runs: 169` at line 2703) and a schema snapshot (line 994). Bump any create/update ceiling or snapshot the description change touches.

**Size: S**

## 8. `result_summary` is NULL on failed runs

**Status: PARTLY FIXED**

**Evidence**
- `libs/backend/cron-scheduler/src/lib/run.store.ts:155-173`: `markFailed` writes `error_message` and `missing_outputs` and leaves `result_summary` NULL.
- The failure reason itself is stored:
  - `job-runner.ts:397-401` calls `markFailed(runId, error.message, undefined, error.outputs)`.
  - `error.message` is `missing required outputs: X` (`job-runner.ts:182-186`) or an SDK error text (`job-runner.ts:573-594`).
- The reason is shown:
  - `cron-job.service.ts:416-417` (`toRunDto`) and `cron-namespace.builder.ts:208-209` (`toRunView`) pass both `resultSummary` and `errorMessage` through.
  - `cron-run-history.component.ts:89-90` shows `errorMessage || resultSummary` for failed rows.
- `ptah_cron_runs` returns `errorMessage`, but it has no field for the tail of the final message.
- For a missing-output failure the agent's final text is dropped.
  - `verifyOutputs` throws from `job-runner.ts:612` without carrying `summary`.
  - So the operator sees `missing required outputs: PREP-DONE` and not the line the agent wrote. This is exactly the #7 case.

**What is missing**
- A `result_summary` (or tail) on failed runs. `MissingOutputsError` has no text payload.

**Recommended fix**
- Add an optional `resultSummary` argument to `RunStore.markFailed` (`run.store.ts:155`) and to `IRunStore` in `libs/backend/cron-scheduler/src/lib/types.ts` (a `markFailed` declaration; `resultSummary` already exists at line 97). Change the SQL to `result_summary = ?`. No schema change is needed: the column exists and is nullable.
- Give `MissingOutputsError` a `readonly tail?: string`.
  - `verifyOutputs` sets it from the final text, last about 500 chars, run through `terminalText()` (`job-runner.ts:206`, which already redacts and caps at `SUMMARY_CAP`).
  - The catch block at `job-runner.ts:397-401` passes `error.tail` as the summary.
- For the SDK-error paths, `summary` is local to the dispatch function. Either wrap the error as a `RunFailure` that carries the last assistant text, or accept that only the missing-output case gets a tail. The second option is the minimum.
- The `ptah_cron_runs` description (`cron.tools.ts:266-273`) already says "result summary, error message". No formatter change is needed beyond that.

**Tests to extend**
- `job-runner.spec.ts` near line 182 (it already asserts the `result_summary` string) and the missing-outputs cases at 519-560.
- `run.store.spec.ts`: the `FakeJobRunsDatabase` at line 76 and the `markFailed` cases.
- `cron-namespace.builder.spec.ts:588` and `cron-job.service.spec.ts:548-565` only need a case with a populated `resultSummary` on a failed run.

**Size: S-M**

## 9. `ptah_agent_message` `delivery:"now"` cuts off lane reports

**Status: PARTLY FIXED. It is guarded, not prevented.**

**Evidence**
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-message-router.service.ts:358-385`, `select()` for `delivery === 'now'`:
  1. If the lane supports steer, the message is steered and nothing is lost.
  2. If steer is unavailable but `interrupt && continuation && handle.interrupt` are supported, the router refuses with `confirmation-required` unless `allowPartialTurnLoss` is true (380-381). With it true, `interruptAndResume` runs (382), and the partial turn work is discarded.
  3. Otherwise it returns `immediate-unavailable`.
  - Claude and root-busy handles are refused outright (370-379).
- The coordinator repeats the check. `agent-message-coordinator.service.ts:862-869` (`refusalFor`) returns `confirmation-required` when `plan.mode === 'interrupt-resume' && allowPartialTurnLoss !== true`.
- Adapters that cannot steer:
  - Kimi: `kimi-cli.adapter.ts:117-119` has steer unsupported, interrupt supported, continuation supported, resume supported.
  - Antigravity: `antigravity-acp-lane.ts:62` has interrupt supported.
  - Grok: `grok-cli.adapter.ts:191` has interrupt supported.
- All three resume the session after an interrupt, because `continuation` is supported. They do not resume the interrupted turn. The turn's partial output is discarded, and that is what the user saw. The tool description says so (`tool-description.builder.ts:1056-1058`: "partial work DISCARDED").
- What `allowPartialTurnLoss` guards: it is an explicit caller opt-in. The tool schema describes it in one line (`tool-description.builder.ts:1084-1088`). The prompt and the lane contract say "some lanes refuse it" (`lane-reporting-contract.ts:46`).
- The failure was almost certainly a caller passing `allowPartialTurnLoss:true`, or a UI confirm (`lane-composer.component.ts:845`).
- No adapter or policy refuses `now` when the turn is a report-writing turn.
- There is also no queue-until-turn-end fallback for `now`. The router returns `unsupported`, and the `queue` path is only taken for `delivery` undefined or `queue`.

**What is missing**
- A safeguard keyed to "this lane is delivering its final report".
- A description that names which adapters lose work.

**Recommended fix (extend the existing architecture, no new delivery mode)**
1. Doc and tool text. Extend the `allowPartialTurnLoss` and `delivery` descriptions in `buildAgentMessageTool` (`tool-description.builder.ts:1078-1088`). State that interrupt-resume on non-steering lanes (Antigravity, Grok, Kimi) discards the in-progress turn, including a report being written. Recommend `queue` for anything not urgent.
2. Behavior, optional. In `AgentMessageRouter.select` (`agent-message-router.service.ts:380`), when `allowPartialTurnLoss` is true and the lane is a lane-contract lane, downgrade to `park` (queue) instead of interrupting. Add a `reasonCode: 'queued-instead'` only if the caller asked for `delivery:'now'` with a soft flag.
   - This is a policy decision for the architect, because it overrides an explicit caller opt-in.
   - The safer minimal option is (1) plus a router log line.
3. Do not add a new capability. The manifest already has `messaging.interrupt` and `messaging.steer` (`cli-adapter.interface.ts:412,446`).

**Tests to extend**
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-coordinator.service.spec.ts:524` (`now` with `allowPartialTurnLoss`).
- The router spec for `agent-message-router.service.ts`.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts` for the description change.
- `agent-message-dispatcher.spec.ts:251`.

**Size: S** for docs only. **M** if the behavior downgrade is added.

## 10. Kimi 5-hour quota shows as "turn telemetry unavailable"

**Status: OPEN for Kimi. Grok is working, with one caveat.**

**Evidence: where the text comes from**
- `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts:83-85` emits `${provider} turn telemetry unavailable.` when the `usage` event has no usage.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:2024-2026` emits `{type:'usage', usage: turnUsage}` only when `exitCode === 0`.
- For Kimi, `acp-session-runtime.ts:1978-2015` reads usage from `wire.jsonl` through `readKimiNativeTurnUsage` (`kimi-native-turn-usage.ts:178-197`).
- On a quota stop the ACP `session/prompt` evidently answers normally with exit code 0, so there is no `error` segment. The wire has no `usage.record`, the read returns a miss reason (`turn-incomplete` or similar), and the lane completes with no deliverable.
- This is inferred, not verified. The ACP prompt may instead throw, in which case `reportFailure` runs (`acp-session-runtime.ts:2020`). The report says the quota error is only in `wire.jsonl`, which supports the exit-0 reading.
- `parseKimiWireUsage` (`libs/backend/provider-session-contracts/src/lib/kimi-wire-usage.ts`) only handles `usage.record`, `turn.ended`, `prompt.completed` and the metadata header. It never reads error records.

**Evidence: the limit-evidence path**
- `limits/lane-limit-classifier.ts:198-206` `MATCHERS` has entries for codex, antigravity, opencode, grok, ptah-cli, anthropic and ollama-cloud, but not `kimi`. `classifyLaneLimit` returns null for Kimi.
- `agent-process-manager.service.ts:4274-4314` (`handleExit`) builds the failure texts and classifies. It sets `stopReason: 'usage-limit'` and `failureKind: 'quota'`, and `recordLaneLimits` (4650-4680) writes ledger evidence.
  - For exit code 0 only structured lines count (`STRUCTURED_EXIT_ZERO_LIMIT_ERROR`, line 236).
  - There is a precedent for exit-0 provider notices: `agyNotice` for antigravity (4282-4286), using `classifyAntigravityQuotaNotice`.
- The shared verdict: `lane-completion-outcome.ts:77-85` writes an outcome row with `failureClass 'usage-limit'`, and `agent-limit.state.ts:224-237` (`recentFailureBlock`) turns it into a `recent-failure` block, which `ptah_agent_list` shows as AT LIMIT.
- Kimi has a limit owner and a plan-usage reader (`lane-owner.resolver.ts:140`, `kimi-cli-usage.source.ts`), but `kimi-cli.adapter.ts:137` says `limitReader: no-reliable-source`.
- Other adapters:
  - Copilot structured `quota_exhausted` goes through `copilotPromptLimit` (`copilot-acp-profile.ts:44-56`).
  - Grok uses `GROK_LIMIT_REGEX` and `GROK_BALANCE_REGEX` (`lane-limit-classifier.ts:75-88`).
  - `STRUCTURED_EXIT_ZERO_LIMIT_ERROR` lists `API Error: Request rejected (402|429)` and Grok 402.

**Grok `usage-limit` stop reason: does it reach ptah_agent_list?**
- Yes in the normal case. `handleExit` sets `stopReason: 'usage-limit'` at 4308-4314, and `failureKind: 'quota'` comes from `limit?.failureKind` (4375).
  - `recordLaneLimits` then records evidence (4673-4680 when a reset is known).
  - The outcome row requires `failureClass === 'usage-limit' && info.stopReason === 'usage-limit'`, and `classifyLaneFailureClass` needs `failureKind === 'quota'` or `rateLimited` (`limits/lane-failure-class.ts:28-29`).
- Caveat: a stop set only through the exit-zero `usageMatched` path has no `failureKind`, so its failure class is not `usage-limit`. It may not reach the verdict. That case is untested.
- I did not trace the 2 s grok lane itself, so the claim that it appears AT LIMIT is inferred from the code.

**What is missing**
1. Surfacing the quota error from the wire.
2. A `kimi` classifier matcher.
3. A path that feeds the exit-0 turn into `handleExit`'s classification.

**Recommended fix**
1. Add to `kimi-wire-usage.ts` a small `parseKimiWireError(lines)` returning the last turn-scoped error record text. This needs a captured quota record, because the record `type` is unknown (`turn.ended` with a non-`completed` `reason` at line 241 is already seen). Capture a real `wire.jsonl` first. No guessing the shape (the profile header at `kimi-acp-profile.ts:21-26` warns about this).
2. In `acp-session-runtime.ts` (the `isKimi` block, 1978-2015), when native usage is missing and the wire has an error record, call `emitError(text)` and `exitCode = 1`. A Kimi quota stop is then a failed turn with an `error` segment, which `handleExit` already reads through `turnErrorTexts`/`laneFailureTexts`.
3. Add `matchKimi` to `lane-limit-classifier.ts` with the 5-hour wording. Include `FIVE_HOUR_REGEX` (line 100) and a window key if the reset is stated. Register it as `kimi: [matchKimi]` in `MATCHERS` (198-206) and add `'kimi-usage-limit'` to the `LaneLimitPattern` union (109-116). Check `laneLimitEvidence` (267-323) for the Kimi owner (pool or window).
4. `ptah_agent_list` then marks the lane AT LIMIT through the existing `recentFailureBlock`, with no new store.
5. Alternatively or additionally, make the "telemetry unavailable" info text say why when Kimi's `missReason` is known. This is cosmetic only.

**Tests to extend**
- `libs/backend/provider-session-contracts/src/lib/kimi-wire-usage.spec.ts`.
- `libs/backend/acp-runtime/src/lib/profiles/kimi-acp-profile.spec.ts`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.spec.ts`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts`. I did not open it, but it is the classifier spec.
- `limits/lane-limit-lookup.service.spec.ts:351` (Kimi owner).

**Size: M-L**, dominated by capturing the wire format.

## Summary

| Item | Status | Size |
|---|---|---|
| 7 | OPEN | S |
| 8 | PARTLY FIXED | S-M |
| 9 | PARTLY FIXED | S (docs) or M |
| 10 | OPEN (Kimi); Grok works | M-L |
