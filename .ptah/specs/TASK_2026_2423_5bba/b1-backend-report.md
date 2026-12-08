# B1 backend report — TASK_2026_2423_5bba (remove lane repeat-call guard)

## Verdict

The backend repeat-call guard has been removed. There is no ask, no pause and no setting left. The tool-call count stays on the completion signal. Legacy `repeat-call` and `repeatedCalls` can still be read. Scoped lint and typecheck pass. The related tests pass (details below).

## Files changed (paths relative to the worktree)

### Created
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-tool-call-counter.ts`: `LaneToolCallCounter` with `observe(segment): void`, `toolCallCount` and `reset()`. It keeps `isNewCall`/`rememberId` and `MAX_COUNTED_IDS = 512`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-tool-call-counter.spec.ts`: tests counting, file-edit counting, ignoring non-tool segments, `reset()`, command-id de-duplication, reset of the remembered ids, and eviction of the oldest id past 512.

### Deleted
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-guard.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-guard.spec.ts`

### Modified (in the brief's list)
- `cli-agents/agent-process-manager.service.ts`:
  - `laneGuards` is now `laneCounters`.
  - `applyLaneGuard` is now `countLaneToolCall`, which only calls `observe`.
  - `releaseLaneGuard` is now `releaseLaneCounter`.
  - Removed the `tracked.repeatedCalls` writes and reads, both `clearLaneAdmission(tracked, 'repeat')` calls, and the `notice.reason !== 'repeat-call'` special case.
  - `continueConversation` still resets the counter. `signalLaneCompletion` still reports `toolCalls`.
- `cli-agents/tracked-agent.ts`: `LaneAdmissionSource = 'budget' | 'inactivity'`. The `repeatedCalls` field is gone, and the `guardToolCalls` doc was reworded.
- `cli-agents/agent-process-manager.service.spec.ts`:
  - The sample `PAUSE_NOTICE` is now an inactivity watchdog pause, with source `'inactivity'`.
  - The `it.each` over `['repeat','inactivity']` became `['budget','inactivity']`, using a `weighted-budget` pause notice.
  - The pause-text test now expects the watchdog text.
- `cli-agents/agent-process-manager.guard.spec.ts`: rewritten as "lane tool-call counter":
  - Repeated or distinct calls never produce a notice, gate, send or stop.
  - `toolCalls` is reported without `repeatedCalls`.
  - The counter is released on exit.
  - A new turn starts a fresh count.
  - The blocked-model tests are kept unchanged.
- `cli-agents/agent-spawn-environment.service.ts` (+ spec):
  - Removed `resolveLaneGuardThresholds`, `DEFAULT_LANE_GUARD_THRESHOLDS`, `warnLaneGuardOnce` and the `LaneBudgetThresholds` import.
  - Renamed `warnedLaneGuard` to `warnedSettings`. This was trivial: it is private, and the only other users are the lane-budget and agent-budget warnings.
  - Removed the `resolveLaneGuardThresholds()` describe block from the spec.
- `libs/backend/platform-core/src/file-settings-keys.ts` (+ spec): removed the key and its default. The spec describe is now "compaction keys" and adds a test that the key is no longer registered.
- `libs/backend/agent-sdk/src/lib/types/settings-export.types.ts` (+ spec): removed the key. The spec now asserts that the key is absent.
- `libs/shared/src/lib/types/rpc/rpc-auth.types.ts`: removed the settings-capability entry.
- `libs/shared/src/lib/types/rpc/rpc-agents.types.ts`: removed `laneRepeatCallStopAt` from the getConfig result and from the setConfig params.
- `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts`: removed the `LANE_REPEAT_CALL_STOP_AT_*` constants, `isLaneRepeatCallStopAt`, the getConfig field, the setConfig validation and write, and `getLaneRepeatCallStopAt`.
- `agent-rpc.handlers.set-config.spec.ts`: the old describe block was replaced by "removed lane repeat-call guard setting (TASK_2026_2423)":
  - getConfig omits the field even when the stored value exists.
  - setConfig with a legacy `laneRepeatCallStopAt` returns success and writes nothing.
- `libs/shared/src/lib/types/agent-action.types.ts`:
  - Added a legacy doc on the `'repeat-call'` member.
  - `formatAgentActionReason` now says "the same tool call repeated N times" (or "the same tool call repeated" when N is unknown). The "in one turn" wording is gone.
  - `agent-action.types.spec.ts` was updated to match.
- `libs/shared/src/lib/types/agent-process.types.ts`: added legacy docs to the `repeat-call` stop reason, the `stopReason` field and `repeatedCalls` on the completion signal. The unions are unchanged.
- Docs:
  - `apps/ptah-docs/src/content/docs/settings/context-management.md`: removed the whole "Lane guards" section, its item in the section list and its mention in the front-matter description. The UI segment is gone, so removing only the table row would have left an empty table.
  - `plugins/ptah-core/skills/agent-lanes/SKILL.md` and `.claude/skills/agent-lanes/SKILL.md`: the `.claude` file is not a byte-identical copy, but it contains the same two passages, so both files got the same edits.
  - `docs/design-system/settings/settings-design-spec.md`: removed the Lane guards row.

### Edited beyond the brief's list
- `cli-agents/lane-completion-envelope.spec.ts`: the legacy repeat-pause test now expects the new neutral wording, and its title says "legacy". This spec failed after the wording fix in item 6.
- `cli-agents/lane-completion-envelope.ts` and `cli-agents/lane-completion-notifier.service.ts`: doc comments only. `repeatedCalls` and the host-stop line are marked legacy. The behaviour is unchanged.
- `libs/backend/platform-core/src/file-settings-manager.spec.ts`: a regression test. A settings file that still contains `agentOrchestration.laneRepeatCallStopAt` loads, other keys still read, and no warning is logged.
- `apps/ptah-docs/src/content/docs/settings/index.mdx`: dropped "lane guards" from the Context Management row.
- `docs/design-system/settings/settings-design-spec.md` line 174: "Instrument band (6 segments)" is now 5 segments, without Lane guards. Line 347 no longer lists `ptah-ai/lane-guards-settings` as a consumer, because the other batch deletes that component.

## Decisions

1. **Removed the `notice.reason !== 'repeat-call'` special case in `laneNoticeParentText`.**
   - Options: keep it for legacy notices, or remove it.
   - Evidence: `laneAdmission` is in-memory only (`tracked-agent.ts:38`). It is filled only by `publishLaneNotice` with source `budget` or `inactivity`, and by `seedResumedBudgetNotices`, which uses budget reasons. A persisted legacy notice never reaches this function, so the case is dead code.
   - Reversible.
2. **Kept the notifier's optional `context.repeatedCalls` input and its pass-through to the signal, marked legacy.**
   - Options: delete it or keep it.
   - Evidence: the brief asks to keep `repeatedCalls` on the completion signal and to leave the envelope rendering unchanged. The existing notifier specs (`lane-completion-notifier.service.spec.ts:825-925`) and the envelope snapshot cover it.
   - Removing it is a small follow-up if wanted.
3. **Rewrote `agent-process-manager.guard.spec.ts` in place instead of deleting it**, so the blocked-model tests keep their file. The file name still says "guard". Renaming it would be cosmetic.
4. **Kept the legacy `'repeat-call'` value in `apps/ptah-electron-e2e/.../lane-mcp-parity-evidence.spec.ts`.** Its zod enum mirrors the shared stop-reason union, and that union keeps `'repeat-call'`.

## Settings-file tolerance evidence

A settings file that still holds the removed key is ignored. It is not rejected.
- `libs/backend/platform-core/src/file-settings-manager.ts:718-724`: `loadSync()` does `JSON.parse` and then `flattenObject`. No key is validated against `FILE_BASED_SETTINGS_KEYS`. The only special cases are `$schema` and `version` (`:907`).
- `:747-759`: the only failure path is a parse or I/O error, which never comes from an unknown key. An unknown key stays in the in-memory map and in the persisted image. Nothing reads it any more.
- Settings import (`libs/backend/agent-sdk/src/lib/settings-import.service.ts:105-108`) reports every `config` key as skipped ("config import not supported"), so an old export that contains the key is skipped, not rejected.
- `agent:setConfig`: an extra `laneRepeatCallStopAt` param is ignored. The new spec test (`agent-rpc.handlers.set-config.spec.ts`, "setConfig ignores a legacy laneRepeatCallStopAt") shows success and no write.
- A new regression test in `file-settings-manager.spec.ts` ("loads a file that still holds the removed laneRepeatCallStopAt key without rejecting it") checks the load path. No tolerant code path was needed.

## Verification (run in the worktree)

| Command | Result |
| --- | --- |
| `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime,@ptah-extension/rpc-handlers,@ptah-extension/platform-core,@ptah-extension/agent-sdk,@ptah-extension/shared` (`.ptah/tmp/b1-lint-typecheck.log`) | PASS: 10/10 tasks succeeded |
| `npm run verify -- --related -p <same 5>` (`.ptah/tmp/b1-related.log`) | 3/5 passed: platform-core, agent-sdk, shared. cli-agent-runtime and rpc-handlers failed, see the next two rows |
| cli-agent-runtime, focused (`b1-jest-car.log`) | 1 failure, a wording assertion: `lane completion envelope action notice › tells the parent a repeat pause ended…` expected the old "in one turn" text. Fixed in the spec |
| `jest --config libs/backend/cli-agent-runtime/jest.config.ts --maxWorkers=2 --changedSince=main` under the verify lock (`b1-jest-car-related.log`) | PASS: 51 suites, 1980 tests |
| `jest --config libs/backend/rpc-handlers/jest.config.ts --maxWorkers=2 --changedSince=main` (`b1-jest-rpc-related.log`) | 358/358 tests passed. 2 suites crashed with a Jest worker OOM ("JavaScript heap out of memory") while another check held memory: `output-style-rpc.handlers.spec.ts`, `register-shared-rpc-handlers.activation.spec.ts` |
| Those 2 suites rerun `--runInBand` (`b1-jest-rpc-oom.log`) | PASS: 2 suites, 86 tests |
| `agent-rpc.handlers.set-config.spec.ts` focused | PASS: 83 tests |
| `lane-completion-envelope.spec.ts` after the fix | PASS: 13 tests |

Lint and typecheck were not re-run after the last spec edit. That edit changed only a string literal and a test title in `lane-completion-envelope.spec.ts`. No build, serve or e2e target was run.

## Out-of-scope observations (not touched)
- `docs/design-system/settings/prototype/settings-prototype.html:799-800,1174` still shows a "Lane guards" block and segment. It is a static design prototype outside this batch.
- `libs/frontend/**` and `tools/ui-class-audit/**` changes in the worktree come from the parallel agent. I did not touch them.
