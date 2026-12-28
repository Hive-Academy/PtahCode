# Fix round 1 (pull request 1)

Findings: `review-r1.md`. Follow `lane-rules.md`. Fix the cause, and write a failing spec first for
each finding. If a finding is wrong, prove it with file:line evidence in the report and skip it.
Do not change: the gap marker (text and ids), `ProviderSessionHistoryPort.read(sessionId, signal)` and
`{ events, stats }`, database schemas, and the behavior of Claude, Codex and Pi chats.

## F1 (codex): S1, S2, S3, S4, M2, M4, Minor
- S1: a running turn keeps its NEWEST rows. An idle entry with an incomplete journal reloads through
  `load`. Merge adjacent text or reasoning chunks of one block if that keeps live ids valid for the
  renderer dedupe; if not, leave them. Limit the journal to entries where the old behavior was
  wrong; Copilot, Grok, Kimi and OpenCode must not lose anything that `main` shows.
- S2: when the host already moved the stream to this tab, bind it and accept. A tab without any right
  to the session stays refused.
- S3: optional `tabId` and `stillDisplayed` on `ChatAbortParams`, sent by the renderer, validated in the
  schema. Old callers without them keep the behavior of `main`. Clear the binding on a tab reset.
  Closing one tab never stops a turn that another open tab shows, and never leaves a turn with no
  viewer. Another branch changes `rpc-chat.types.ts`, `chat-rpc.schema.ts` and
  `chat-lifecycle.service.ts`: keep those edits minimal and add only new lines where possible.
- S4: bound the wait for the process exit with the existing close timeout. Without a confirmed exit,
  reject as unavailable and do not resume.
- M2, M4 (clear `drop` when the fill returns), Minor (one log line, no content).
Report: `fix-r1-f1-report.md`.

## F2 (gemini): S5, M1, M3
- S5: no path may read the full range in one synchronous transaction. Prefer one read-only
  connection that holds a WAL read transaction across the yields, always released (abort, error,
  dispose), with no second connection left open. If the store cannot do that safely, use bounded
  retries with a delay, then the last complete summary marked as partial. No schema change. Add a spec
  that writes between slices.
- M1: do not cache partial valuations or an unavailable price source; every entry expires after 60 s.
- M3: remove the in-flight entry before the abort.
Report: `fix-r1-f2-report.md`.

### Added constraint for S3 (F1)
`provider-carry-over.service.ts` sends `chat:abort` with `{ sessionId, source: 'carry-over' }` and no
`tabId`, on purpose. This call must end that session exactly as on `main`, also when a tab with
another session is open. Do not use a tab guess or a stale binding for a call without `tabId`. Add a spec.
In `message-sender.service.ts` change only the `chat:abort` call. Report any change of
`findLiveChatSessions`, `endSession` or `ChatStreamBroadcaster`: another branch calls them.
Coordinator check of the final diff for the other branch: `findLiveChatSessions`, `endSession`,
`closeSession`, `canSendFollowUp`, `queuedInputCount`, `ChatStreamBroadcaster`, final form of `hasOtherBoundTab`.
