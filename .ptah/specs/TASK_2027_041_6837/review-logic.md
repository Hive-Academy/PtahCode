# Code Logic Review — `TASK_2027_041_6837`

Scope: `git diff origin/main...HEAD` at 5c6472de94. No product code was changed.

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 7/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 1              |
| Moderate issues     | 2              |
| Minor issues        | 2              |
| Failure modes found | 3              |

The limit plumbing is correct. One child route is not detected (S1), so the score is not in the 9-10 band. It is above 5-6 because new and resumed children, full-auto children and top-level chats behave as stated.

## Serious

### S1. The successor of a child from a chat handoff keeps native sub-agents

- File: `apps/ptah-electron/src/di/codex-chat-thread-limits.ts:56-77`. Related: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2244-2250` (carry-over `chat:start`) and `:2892-2937` (`startHandoffSession`).
- Scenario:
  1. A child session is continued through one of these two paths. Examples are the user's carry-over from a child tab, and `startHandoffSession` with a source that carries `isChildSession` but is not a live registry child (a full-auto child resumed after a restart).
  2. Both paths mark the successor with `delegateFirst.begin(tabId, 'child')` and `pendingChildHandoffs`.
  3. The metadata flag is written only after the real session id is known (`:1123-1130`).
  4. At profile time there is no `sessionId`, and neither `SessionChildRegistry` nor the spawner has the new tab id. The resolver returns top-level limits.
- Impact: the successor keeps native sub-agents for its whole live thread. This is the usage problem the task fixes, and it breaks "A child session has no native sub-agents". A later resume disables them through the stored flag, so the behaviour also differs between the two opens.
- Not affected: a handoff of a live spawned child through `succeed()`. `registry.succeed` runs before `startOnHost`.
- Fix: also treat the session as a child when `SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE` (if registered) returns `sessionState({ tabId })?.kind === 'child'`. This is the same source `chat-session.service.ts:1747` uses. Add a spec for it.
- Evidence level: read from the code; I did not run this route.

## Moderate

### M1. The composition wiring has no spec

- File: `apps/ptah-electron/src/di/codex-runtime-composition.ts:1210-1224`.
- Scenario: someone removes `threadLimits` from `prepared`, drops `sessionId`, or moves the resolver after `ports.profile`. All three new specs still pass: the resolver, the adapter with a stubbed `profile`, and the runtime with hand-written options. No other Electron spec mentions `threadLimits`. The chat is then unlimited again with no error, or a failed resolve strands a credential.
- Fix: one composition spec that calls the registered `profile` port and asserts `prepared.threadLimits` for a start and a resume, and that a resolver failure never calls `ports.profile`.

### M2. Nothing records which limits a thread got

- File: `apps/ptah-electron/src/di/codex-chat-thread-limits.ts:36-53`.
- Scenario: child detection misses (as in S1), or a user asks why a chat has no sub-agents. No log line shows the decision, and a failure looks like normal operation.
- Fix: one debug or info log with the three values and the session or tab id.

## Minor

### m1. The removal of sub-agents in child sessions is not documented

- File: `apps/ptah-docs/src/content/docs/settings/context-management.md:69-77`.
- The compaction text is true for `openai-codex` and `codex-api`, and the other providers keep their own limit. No user-facing text says that a Codex child session has no native sub-agents. Add one sentence where child sessions or Codex are documented.

### m2. The bundled-retry spec covers a path no chat uses

- File: `libs/backend/codex-runtime/src/lib/codex-thread-limits.spec.ts` ("keeps the limits when the first turn moves to the bundled executable").
- A search of `apps` and `libs` found no production caller of `retryFirstTurnOnBundle`. The retry that chats do use is the loop in `openContext` on `CodexUnsupportedMethodError`. It keeps the limits because `consumerConfig` is built before the loop (`codex-runtime.ts:477`), but no spec pins it. Add that case.

## Checks that found no defect

- **Callers.** `CodexRuntime.open` for Codex is called by the chat adapter, the lane adapter and compositions, and the background runner. Lane and background callers pass no `threadLimits`, so `applyCodexThreadLimits` returns their config unchanged. Only Electron composes `createCodexChatHostPorts`. The `guardChatRuntime` proxy forwards the options.
- **Child detection.**
  - New child: `registry.add` runs before `startOnHost`.
  - Resumed child: `childLimit` or `isChildSession` is stored, and the spawner writes a limit record for unlimited (full-auto) children too.
  - Live full-auto child: found in the registry whatever its level.
  - Top-level chat and top-level handoff successor: I found no path that marks them as a child.
- **Credential release.** The resolver runs before `ports.profile`, so its failure strands nothing. Nothing that can fail in practice was added after the profile. The adapter's existing failure paths release `prepared`.
- **Invalid settings.** `readBudget` returns only positive safe integers, and an invalid threshold is treated as unset. A hand-edited setting cannot make the strict schema refuse an open.
- **Resume and `codex-api`.** The profile and its fingerprint are unchanged. `thread/resume` receives the same `config` as `thread/start`. `mergeCodexApiProviderConfig` keeps the new keys.
- **Gateway.** It gets compaction and output limits and keeps sub-agents unless it is a child.
- **Formatting hunks.** I compared token streams for `codex-runtime.ts` and `codex-runtime-composition.ts`; the only differences are the intended additions and added parentheses. In `advanced-settings.types.ts` the only text change is the help string (plus quote style). The docs hunks are table padding and the one sentence. No behaviour change found.

## Five logic questions

1. **Silent failure:** S1 opens a child without its restriction and reports success.
2. **Unexpected user action:** continuing a child chat into a new session (S1).
3. **Wrong answer from input data:** none found for the settings values.
4. **Dependency failure:** a throwing compaction provider or metadata read fails the open, before any credential is issued.
5. **Not in the requirements:** a decision log (M2) and documentation of the child restriction (m1).

## Data flow

1. Compaction settings and child sources go to `resolveCodexChatThreadLimits`. Gap: the delegate-first child state is not read (S1).
2. The `profile` wrapper adds `threadLimits` to the prepared open. Untested (M1).
3. `openContext` in the adapter passes it in the open options. OK.
4. `applyCodexThreadLimits` adds the keys to `config`. OK.
5. `thread/start` or `thread/resume` sends the config. OK.

## Requirements fulfilment

| Requirement                                              | Status                   | Gap                    |
| -------------------------------------------------------- | ------------------------ | ---------------------- |
| 127,500 default, saved size wins, none when off          | COMPLETE                 | none                   |
| Tool output cut at the saved size                        | COMPLETE                 | none                   |
| Child has no native sub-agents; top-level keeps them     | PARTIAL                  | S1                     |
| A thread from before the change still resumes            | COMPLETE by code reading | see residual risk      |

## Verification and residual risk

- Focused Jest runs passed: `codex-chat-thread-limits.spec.ts` 8/8, `codex-thread-limits.spec.ts` 12/12, `codex-chat-adapter.spec.ts` 211/211.
- I did not run typecheck or lint.
- D4 records a real Codex check for `thread/start` only. The `thread/resume` spec mocks `RuntimeContext.open`, so acceptance by a real executable on resume is unverified.
- Older installed Codex versions were not checked against these keys. A config rejection does not fall back to the bundled executable for chats.
- Codex chats now compact at 127,500 tokens by default. Size advice set higher (for example "Suggest a new session at", 300,000) may never trigger for them. I did not trace whether it applies to Codex chats.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH on the plumbing, MEDIUM on S1 (not run).
- Top risk: a handed-off child keeps native sub-agents.
- A robust version would add: the delegate-first check, a composition spec and a decision log.

REVISE
