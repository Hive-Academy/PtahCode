# Code logic review - TASK_2026_2357_e61c (uncommitted D1 change)

Verdict: REVISE (0 Blocking, 2 Serious, 4 Moderate, 2 Minor). I did not run any checks, per the brief.
Core design is sound: the guard fires only after a native-route result and fails closed on most races. The
gaps are subagent/stopTask false positives, result-subtype blindness, and test coverage.

Files read in full: `false-cancellation-guard.ts`, its spec, the pump/registry/control/executor diffs, and
`stream-transformer.ts:420-465`.

## Answers to the brief

- Real user deny. Permission-prompt deny and AskUserQuestion decline both return `behavior: 'deny'` from the
  wrapped `canUseTool` (`session-query-executor.service.ts` diff ~1823-1833). `recordDeny` runs before
  the SDK emits the tool_result, so there is no decision/result race. The candidate is skipped if
  `turn.denied.has(id)` (`false-cancellation-guard.ts:152`) and rechecked at `:103`. A throw from `canUseTool`
  is not recorded (see M1).
- Renderer stop or host interrupt: every `control.*` interrupt and abort calls `recordAbort` first, which
  sets `turn.interrupted`. This is covered at `guard:67,98,103,118`. The stop site `control.interruptCurrentTurn` is instrumented.
- Stop or session end: pump re-checks `registry.find`, `ending`, `signal.aborted` synchronously before enqueue
  (`session-stream-pump.service.ts:561-566`). The executor tap checks the same (`executor ~1913`).
- User typed after the cancellation: `recordHumanInput` at send entry (`pump:464-469`, before the `await`
  at message construction). It sets `humanInputAfterCancellation` (`guard:82`, checked `:111`), bumps
  `humanInputCount` (`isCurrent` `:119`) and makes `messageQueue.length>0` refuse (`pump:565`). Good.
- Loop: the cap is 2 per resolved `message.session_id` per rolling hour (`guard:170-182`). Entries are keyed
  by SDK session id, so they survive query replacement and resume. `admit()` is single-use (`:121-126`).
  The continuation turn can itself be cancelled, but the cap bounds it. The cap is in memory only and a
  host restart resets it (Minor m1).
- Queue and gates: `streamPump.sendMessage` is the normal path. No bypass of admission, account or
  permission gates occurs. The continuation is a user message inside the live query, so `canUseTool` still
  runs. There is no deadlock: `sendMessage` does not wait on the turn claim (`pump:441-600`).
  `waitForMonitorMessage` has a timeout and only warns (`stream-transformer.ts:437-465`).
- Diagnostics: bounded at 8 per query via a WeakMap (`guard:12,66`). Logs contain fixed origin strings,
  session id and epoch ms, with no content. Each `recordAbort` precedes its abort or interrupt with no
  await or throw between them. Nothing in the ordering changed. `recordAbort` cannot throw unless the logger does
  (Minor m2).
- Other providers: `guardEnabled = rec.capacityRoute?.kind === 'native'` (`executor ~1824`). `resolveCapacityRoute`
  returns native only for direct Anthropic (`executor:140`). Codex, provider-session and ptah-cli
  (custom base URL) use other adapters or non-native routes. `recordAbort` and `recordHumanInput` still run for
  every record, but they are inert unless `observe` is called.

## Serious

### S1. Subagent/background messages are not filtered; subagent stop is not an observed interrupt
- `false-cancellation-guard.ts:141-156`: the user-message branch never checks `message.parent_tool_use_id`.
  A tool_result inside a subagent (Task) with the stock text becomes the turn candidate. The host stop path
  `subagent-message-dispatcher.ts:289` (`query.stopTask`) is NOT instrumented with `recordAbort`, so a real
  user "stop subagent" produces a stock cancel result, no `interrupted`, no deny, and the guard continues the
  parent turn. That is an action the user did take.
- Fix: skip blocks when `message.parent_tool_use_id` is set (or when the id was not seen in a main-thread
  assistant tool_use). Also call `recordAbort(rec, 'subagent.stop-task')` before `stopTask` (and for
  `markAllInterrupted`, `control.ts:~303`). Add a test.

### S2. Result subtype and `is_error` are not checked
- `guard:96-103`: any `result` message closes the window, including `error_max_turns`,
  `error_max_budget_usd`, `error_during_execution` or an interrupted run's error result that the host did not
  initiate (e.g. a CLI process kill). A continuation is queued after a budget or turn-limit stop, which the user
  would read as Ptah overriding a limit.
- Fix: require `message.subtype === 'success'` and `!message.is_error` before returning an admission.
  Add a negative test. The only result in the specs is `subtype: 'success'`.

## Moderate

- M1. `canUseTool` throw or timeout path is not recorded (executor wrapper, diff ~1826): the wrapper has no
  try/catch. If a gate throws, the SDK may emit a deny-like tool_result with the stock text, which the guard
  treats as false. Record the id in a `finally` when the call rejects or the signal is aborted.
- M2. Other deny sources are not recorded: hook-based denies (PreToolUse), `permissionMode: 'plan'` or
  `dontAsk` auto-denies and settings deny rules never reach `canUseTool` and produce text variants that may
  include the stock prefix. Confirm with the repro report. If the stock text is shared, these are false
  positives. Mitigate by only firing when `canUseTool` was actually consulted for that id (record an
  "asked" set) or document the assumption.
- M3. `guard:154` uses `??=`: only the first cancelled tool is the candidate. If the first is a real deny
  (skipped at :152) and a second is a false cancellation, that works. If the first is false and the
  second a real deny, the real deny is ignored at :103 (checks only the candidate). Parallel tool calls can then
  yield a continuation after a partially real denial. Track all candidates and suppress if any
  tool_result in the turn was a Ptah deny or non-stock.
- M4. Attribution is text only (`false-cancellation-guard.ts:14`), `origin` is undefined. It is
  persisted and replayed as a human user message, and `recordHumanInput` skips it only via the options flag.
  History replays and message exports will show it as the user's words. The design note acknowledges the
  renderer drops non-human echoes. Accept for now, but add a follow-up task.

## Minor

- m1. Cap is process-local (`guard:55`); restart resets it. Acceptable if documented.
- m2. `reserveContinuation` consumes quota at `admit()` (`guard:127`) even if the later `messageQueue.push` is
  never reached (nothing between them can fail today, so only a fragility). A mid-turn human steering message
  already yielded before the cancellation does not suppress the continuation (humanInput before candidate is
  not counted, `guard:82`).

## Tests: do they prove each rule?

- False cancellation gives one continuation: yes (executor spec, `it.each` 'false cancellation', one
  `createUserMessage` plus queue length 1; the result is delivered twice, so the one-per-turn rule is proven).
- Real deny gives none: yes, but only via the wrapped `canUseTool` in the harness (spec ~299-306).
- Interrupt gives none: yes, through the real `SessionControl.interruptCurrentTurn`.
- User message after gives none: yes. Stop gives none: yes.
- Cap and window: guard spec lines 29-47, good, including the cross-query and cross-session cases.
- Gaps: the false-positive scenario uses a `task-notification` trigger, not a normal human turn. There is no test for a
  subagent result (S1), an error result subtype (S2), the thrown `canUseTool` (M1), the two-candidate case
  (M3), an AskUserQuestion decline, or a non-native route not firing (`guardEnabled` false). The first
  guard-spec 'deny' recheck passes `recordDeny` on a new id equal to the candidate only. The
  report states live Electron behavior is unverified.

## Verdict

REVISE. Fix S1 and S2 (small: two conditions plus one instrumented call) and add tests for S1, S2 and the
non-native route. M1-M3 are recommended in the same pass. After that, I expect APPROVED.
