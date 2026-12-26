# F1 repair report

All seven F1 findings were reproduced and fixed. The final focused run passed 948 tests in 17 suites. All eight type checks passed. ESLint finished with zero errors and four size warnings.

The paths below use `chat/` for `libs/backend/rpc-handlers/src/lib/chat/`, `host/` for its `provider-session-host/` directory, `handlers/` for `libs/backend/rpc-handlers/src/lib/handlers/`, `sdk/` for `libs/backend/agent-sdk/src/lib/provider-session/` and `ui/` for `libs/frontend/chat/src/lib/services/`. Line numbers refer to the resulting worktree. The findings together list all 19 F1 code and spec files.

## S1 — Running and idle history

**First failures.** In `host/provider-session-pool.spec.ts:1101` the tail case lost delta 5010 and the idle case never called load. The four fresh-entry cases at line 402 and oversized content at line 1197 also failed. A stronger check at lines 1101 and 1164 caught an intermediate implementation evicting the user echo.

**Cause and repair.** Overflow stopped all subsequent output, and the pool served that snapshot indefinitely. `host/provider-live-history.ts:78-87,128-134,140-202` marks any loss as incomplete, evicts oldest whole turns first and then removes oldest output while preserving the prompt and assistant start. Text and reasoning chunks retain their projected event IDs. Combining them would lose IDs used by the renderer to suppress delayed duplicates in `ui/chat-store/session-history-replayer.service.ts:106-140`. The gap text and IDs are unchanged.

`host/provider-session-pool.ts:353-371,641-651` serves incomplete snapshots only during a running turn. An idle incomplete entry reopens through native load. A load-capable Antigravity entry can journal from any open, including fallback resume. Other non-Pi profiles journal only after a real load, where subsequent prompts would otherwise leave the initial replay stale.

**Result and risk.** Passed for both limits, oversized content, idle reload and the provider matrix. The journal still caps retained rows at 5,000 and serialized characters at 2,000,000, excluding native replay and the snapshot-only gap. Unfit text can shrink to its final 4,096 characters and an unfit non-text row can be omitted. A fuller idle replay depends on the native store and its own limits.

## S2 — Follow-ups after failed history

**First failure.** `chat/session/chat-session.follow-up-queue.spec.ts:764` rejected the newly admitted stream owner with a stale binding.

**Cause and repair.** Successful history was previously required even after the host moved the stream. `chat/follow-up/chat-follow-up-queue.service.ts:344-360` accepts the current owner and refreshes its session binding. A temporary replay alone gives another tab no queue rights.

**Result and risk.** Passed, including refusal of an unrelated tab and the existing shared-view test at line 826. This depends on the resolver reporting the admitted stream tab accurately.

## S3 — Closing and resetting the actual view

**First failures.** `chat/session/chat-session.follow-up-queue.spec.ts:775,797` released the wrong tab during admission and skipped interruption with stale bindings, including legacy calls. `handlers/chat-rpc.schema.spec.ts:379` accepted malformed fields. `ui/closed-tab-session-ender.service.spec.ts:195` missed reset cleanup. `ui/message-sender.service.spec.ts:1756` missed a background viewer.

**Cause and repair.** Stream ownership can lag the renderer, and stale bindings cannot count viewers. `libs/shared/src/lib/types/rpc/rpc-chat.types.ts:403-406` and `handlers/chat-rpc.schema.ts:310-311` add optional UUID tabId and boolean stillDisplayed. `ui/message-sender.service.ts:684-690` supplies both on streaming close/reset, including first-turn fallback. `libs/frontend/chat-state/src/lib/tab-manager.service.ts:695-717` checks active, cold and background tabs and other surfaces, excluding the departing tab. `ui/closed-tab-session-ender.service.ts:49-76` sends abort on idle last close. Shared close and reset release the old binding through chat:tab-closed. The existing reset event already carries the old session.

`chat/session/chat-session.service.ts:3898-3918,4011` releases only the named provider view when another viewer remains. Last close and callers without viewer fields retain the stop path. Pi streaming close keeps its prior interruption behavior. `chat/follow-up/chat-follow-up-queue.service.ts:404-409` clears only matching replay and binding records, protecting a later rebind.

**Result and risk.** Passed, including Pi at line 738 and the two-tab queue and final interrupt at line 859 of the session spec. The renderer reports a point-in-time view of its own workspaces and surfaces. Independent windows and transport failures during fire-and-forget cleanup were not tested live. The shared-view Pi guard uses session metadata.

### S3 carry-over and branch overlap

`ui/provider-carry-over.service.ts:537` intentionally sends only sessionId and source. In `chat/session/chat-session.service.ts:3900-3904,3933-3935`, an absent tabId bypasses viewer inference and goes through normal withdrawal and interruption. The extra carry-over case passed on its first run with the S3 fix in place (`f1-carry-over.log`). No additional backend behavior change was needed. `chat/session/chat-session.follow-up-queue.spec.ts:811,917-941` checks a different open session, stale bindings, exactly one interrupt of the requested session with internal-abort, and no stream-tab lookup or binding clear. The table also covers tab-close and tab-reset with stillDisplayed alone.

The only changed line of `ui/message-sender.service.ts` is the chat:abort payload at line 685. The shared lookup lives in the tab manager that handles reset. `libs/frontend/chat-state/src/lib/tab-manager.service.spec.ts:1408` first failed before that method existed (`f1-viewer-red.log`), then passed with a real background tab, an unrelated viewer, and a second viewer of the same session. Send guards, findLiveChatSessions, endSession, closeSession, canSendFollowUp, queuedInputCount and ChatStreamBroadcaster are unchanged by F1. The obsolete hasOtherBoundTab method and its ChatSessionService type reference were removed. There are no remaining library references. The delivery coordinator handles M2.

## S4 — Unconfirmed process exit

**First failures.** Both fake-timer cases in `host/provider-session-pool.spec.ts:424` stayed pending after the close timeout, on rejection and on late success.

**Cause and repair.** Process exit was awaited without a deadline. `host/provider-session-pool.ts:45,701-720,884-903` applies the existing five-second close timeout to the watched exit on both paths. Unconfirmed exit returns unavailable without resume. The failed attempt releases its credential, reservation and lock. Its PID remains tracked until actual exit.

**Result and risk.** Both passed, including no second open, subsequent acquisition and late ledger removal. The timeout cannot force an OS process to terminate. Tracking depends on the runtime reporting spawn.

## M2 — Hidden readers after overflow

**First failure.** `chat/streaming/chat-stream-delivery-coordinator.service.spec.ts:76` missed the reader reload when the owner was revealed first. The added lifecycle test in `chat/session/chat-session.follow-up-queue.spec.ts:749` also failed before binding support was added.

**Cause and repair.** Revealing the owner cleared the only overflow flag. `chat/streaming/chat-stream-delivery-coordinator.service.ts:291,401-421` marks sibling views at overflow and consumes a pending reload after checking reveal generation. `chat/follow-up/chat-follow-up-queue.service.ts:306-319,380-409` stores one flag per existing binding, preserves it on same-session refresh and discards it with the binding on reset, retirement or rebind.

**Result and risk.** Both reveal orders and one-shot cleanup passed. Recovery still depends on a successful history read and the retained history available to that provider.

## M4 — Temporary context dip

**First failures.** `sdk/antigravity-compaction.spec.ts:5` reported automatic compaction after 50,000 → 15,000 → 49,000 or 51,000 tokens.

**Cause and repair.** A pending drop survived recovery. `sdk/antigravity-compaction.ts:45-52` rechecks each sample against the original baseline, retains the latest sustained low and clears the candidate when either threshold ceases to hold. Manual compaction is unchanged.

**Result and risk.** Both sequences passed with no transcript reset. Automatic detection remains heuristic. There was no live automatic compaction trace to validate.

## Minor — Truncation diagnostic

**First failure.** The warning case in `host/provider-session-pool.spec.ts:1101,1150-1154` received no warning after overflow and repeated reads.

**Cause and repair.** Journal loss had no support diagnostic. `host/provider-live-history.ts:82-87` logs exactly one fixed warning per truncated journal, `Provider live history truncated.`, with no identifiers, prompt, output or tool content.

**Result and risk.** Passed the exact argument and call-count assertion. The one-time warning intentionally gives no loss volume. A missing prefix alone continues to use the existing fallback diagnostic.

## Provider compatibility

The matrix in `host/provider-session-pool.spec.ts:402,454` exercises all four profiles with load support simulated. It verifies native idle history after fresh open and resume, and preserves send-first resume. No provider capability was enabled. S4 and M4 apply only to Antigravity.

| Provider | History and diagnostic | Follow-ups, close and resync |
| --- | --- | --- |
| Copilot | Electron enables load. Only load-opened entries journal later sends, warn on truncation and reload incomplete idle history. | S2, S3 and M2 apply to its live provider sessions. |
| Grok | Fresh and resumed entries keep native history when supported. Only actual load opens use the journal and warning. | S2, S3 and M2 apply on the shared provider-session path. |
| Kimi | Electron disables load, so no new journal or warning there. The simulated load-enabled case follows the same load-only rule. | S2, S3 and M2 apply on the shared provider-session path. History availability is unchanged. |
| OpenCode | Fresh and resumed entries keep native history when supported. Only actual load opens use the journal and warning. | S2, S3 and M2 apply on the shared provider-session path. |

Electron flags are in `apps/ptah-electron/src/di/provider-session-composition.ts:155-170`. Claude and Codex retain their abort paths. Pi is excluded from journaling and retains its streaming stop path. Ownership and resync operate on live provider-session records. The history port, response shape, database schemas and F2 files were untouched.

## Remaining review observations

The separate `review-r2.md` records follow-up risks beyond the R1 request. Compacting only a tool input can still display the gap and force an idle reload (N1). A partial fill recovery can suppress an actual compaction if the drop falls below one third (N2). For Copilot, Grok, Kimi and OpenCode, a running fresh or resumed entry without a journal retains the busy response from main (N4). These are recorded here for coordination.

## Verification evidence

- Initial failures in `.ptah/tmp/f1-{rpc,sdk,ui}-red.log` numbered 18, 2 and 13 respectively. Supplemental failures are in `f1-anchors-red.log` and `f1-binding-red.log`.
- Ran each focused Jest group through `node scripts/verify.mjs --exec --task <name> -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`. The final logs in `.ptah/tmp/` include the suite paths.
- `f1-rpc-final.log` passed 468 tests in 11 suites, including fake ACP, the history port, queue, abort/resume, schema and stream delivery. `f1-sdk-final.log` passed 186 in 2 suites. `f1-ui-final.log` passed 214 in 3 suites including history replay. `f1-viewer-final.log` passed 80 in the tab manager suite.
- `npx tsc --noEmit --project <config>` exited 0 for tsconfig.lib.json and tsconfig.spec.json in libs/shared, libs/backend/agent-sdk and libs/backend/rpc-handlers, plus tsconfig.lib.json in libs/frontend/chat and libs/frontend/chat-state.
- `npx eslint <19 changed TypeScript files>` exited 0. `.ptah/tmp/f1-eslint.log` reports max-lines warnings for provider-session-pool.ts, chat-session.service.ts, tab-manager.service.ts and message-sender.service.ts. The initial missing project graph warning was absent on the final run. No Nx command was run.
- No live provider or Electron session was started. Coverage is focused unit and simulated runtime coverage. No build, end-to-end run or Git mutation was performed.
