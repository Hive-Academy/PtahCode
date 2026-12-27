# Batch B1 – Load and continue a running provider session

## Behavior

- A matching live pool entry returns a snapshot under the existing session lock. A read leaves the process, credential, and active turn in place. Native id and connection checks still protect against reading a different session.
- For an existing native session on a history-capable ACP runtime, even a send-first attach uses `load`. A later `resume` cannot supply the old transcript while a prompt is running. A new session starts with an empty prefix. Pi and runtimes without native load retain their existing attach behavior.
- Each history-capable entry keeps the original bounded ACP replay and an in-memory journal. It subscribes before submitting each prompt, records user text only on admission, and projects subsequent output under the Ptah session id with the live event ids. Rejection, terminal, and entry disposal release subscriptions. The journal retains image counts only. Its separate budget is 5,000 flat events and 2,000,000 serialized characters. It drops whole older turns first, marks a truncated current turn, reserves room for completion, and compacts tool inputs over 4,096 characters before projection.
- The renderer reuses its replay fence. It finalizes completed history while leaving the current assistant reply open. It filters overlapping, seeded, and late events by id for the receiving tab. Distinct deltas with identical text and changed tool presentations sharing a card id still apply. The cold switch reconciles liveness and requests another read on fence overflow.
- For a hidden provider stream owner, viewport delivery uses one visible reader and the renderer's existing session fan-out. Hidden provider deltas preserve separate ids across the snapshot boundary. A discarded tail triggers history resync on reveal.
- A temporary reader can receive fenced events during the history request. Only a successful load or an established session binding grants follow-up access. The original tab's stream counts toward liveness. A tab-close with another bound view releases the closing tab and leaves the queue and turn alive.

- After one or more whole turns are evicted, each snapshot adds a single completed assistant message between native replay and retained turns. Its exact text is `… [Provider history truncated]`, shared with the oversized-turn notice. Its message id `provider-history-gap:<sessionId>`, three row ids, and first evicted prompt timestamp stay stable across reads. It uses existing history events, consumes no journal budget, and leaves a running last turn open. The history port contract is unchanged.

## Send-first attach and failure behavior

- Electron's `PROFILE_TABLE` in `apps/ptah-electron/src/di/provider-session-composition.ts` enables load for **Antigravity and Copilot**. Copilot is the only additional profile affected. Kimi and Pi keep their previous paths. This choice applies to a cold attach with a stored native id. A matching warm entry is reused.
- A send waits for the full `session/load` response, including replay, before dispatch. The collector's memory cap limits retention. ACP allows 45 seconds for initialization and 90 seconds for session setup. If load is unadvertised but resume is advertised, ACP can select resume at capability negotiation.
- **Open risk reported to the coordinator.** An advertised load that ultimately fails or times out rejects the open and the send before `session/prompt`. The runtime tears down the failed open and the pool revokes its credential. There is no automatic retry via resume or silent new conversation. A send that could have worked with resume can therefore fail. An unconditional fallback would lose the native history prefix. This addition stays within the requested history helper and pool specs. See `attachExistingSession` and `setUpSession` in `acp-session-runtime.ts` and the admission catch in `provider-session-turn-stream.ts`.

The coordinator assigned load-failure fallback to the next lane in `b1b-brief.md`. B1 leaves that behavior unchanged.

## Files changed

Under `libs/backend/rpc-handlers/src/lib/chat/`

- `provider-session-host/provider-live-history.ts` (new), `provider-session-host/provider-session-pool.ts`, `provider-session-host/provider-session-pool.spec.ts`
- `follow-up/chat-follow-up-queue.service.ts`
- `session/chat-session.service.ts`, `session/chat-session.follow-up-queue.spec.ts`
- `streaming/chat-stream-delivery-coordinator.service.ts`, `streaming/chat-stream-delivery-coordinator.service.spec.ts`

Under `libs/frontend/chat/src/lib/services/chat-store/`

- `session-history-replayer.service.ts`, `session-history-replayer.service.spec.ts`
- `session-loader.service.ts`, `session-loader.service.spec.ts`

## Verification

Logs are in `.ptah/tmp/b1-*.log`. Focused Jest used the lane's `scripts/verify.mjs --exec` command, each project's Jest config, `--runInBand --coverage=false --runTestsByPath`.

- Failing first – `red.log` had five failures across running reads, replay completeness, follow-up ownership, and two-tab close. `red-renderer.log` and `red-pipeline.log` caught replay and cold-switch failures. `red-viewport.log`, `red-limit.log`, `red-tool.log`, `red-overflow.log`, and `red-merge2.log` cover hidden delivery, payload bounds, tool updates, overflow, and cross-boundary merging.
- Eviction regression – `gap-red.log` failed with zero marker rows instead of three. The tests also verify no marker before eviction, multiple evictions producing one notice, stable ids and timestamp across reads, replay order, and the open final reply.
- Backend – 289 passed in 9 suites (`gap-backend.log`). The pool, fake ACP, history port, follow-up queue, session follow-up and resume/activate, stream delivery, broadcaster, and DI suites ran.
- Renderer – 244 passed and two skipped across four suites (`gap-ui.log`). These cover session loading, resync seeds, history replay, and replay admission.
- `npx tsc --noEmit --project` passed for `libs/backend/rpc-handlers/tsconfig.lib.json`, `libs/backend/rpc-handlers/tsconfig.spec.json`, and `libs/frontend/chat/tsconfig.lib.json`. `libs/frontend/chat/tsconfig.spec.json` reported 388 errors. Of these, 41 are on unchanged lines in the two edited spec files. The other 347 are outside B1.
- Baseline comparison – the same TypeScript CLI project ran again with the four changed frontend files supplied from HEAD in memory, leaving other lanes in place. All 388 diagnostic lines matched in order, including file, line, column, error code and first line of the message (`ui-spec-final.log` and `original-spec.log`). There were zero new errors. The full frontend spec type check remains red. Scoped Ptah diagnostics also reported spec errors.
- The earlier TS2322 in `message-node.fn.ts` cleared on the final library check. B1 left `stream.ts`, `node.ts`, and `message-node.fn.ts` untouched.
- Rechecked after the eviction fix (`gap-checks.log`). Both backend TypeScript projects and the frontend library passed. Ptah reported zero errors for the two files changed in the addition. All 388 frontend spec diagnostics in `gap-ui-spec.log` again matched `original-spec.log` exactly.
- `npx eslint` on all 12 files exited successfully with 15 warnings for file length, existing non-null assertions, and an existing empty method (`gap-lint.log`). The initial run lacked the Nx project graph. The final run emitted no missing-graph warning.

## Limits and risks

- Beyond the journal bounds, older post-load turns can be evicted and oversized input or output can be abbreviated. Reattaching a stored history-capable session pays the cost of loading its native replay.
- The tab-close abort RPC carries only a session id. The guard uses the live provider's stream tab, following the renderer convention that other views report closure with an explicit tab id via `chat:tab-closed`.
- Tests use fake provider events and the actual renderer replay pipeline. No running Electron window or real Antigravity CLI session was exercised.
