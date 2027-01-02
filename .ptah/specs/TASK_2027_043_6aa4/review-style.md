# Code Style Review — `TASK_2027_043_6aa4`

Scope: `git diff origin/main...HEAD` at c0752c2d91. Reviewed run identifier: none kept.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 7/10 |
| Assessment | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 1 |
| Minor issues | 4 |
| Files reviewed | 10 (diff), plus the helpers they call |

Checks run: `prettier --check` clean; `eslint` on the changed `.ts` files has 0 errors (one
`max-lines` warning on `session-metadata-store.ts`, a file that was already oversized);
`tsc --noEmit` clean for `tsconfig.lib.json` and `tsconfig.spec.json` of `rpc-handlers` and
`agent-sdk`. Jest was not run (not in the allowed checks), so the "fails without the change"
judgement below comes from reading the code.

## Moderate issue

### "Last recorded activity" means different things per runtime, and the limits name only Codex

- File: `libs/backend/agent-sdk/src/lib/session-metadata-store.ts:2547`,
  `.ptah/specs/TASK_2027_043_6aa4/context.md:44`
- Claude chats are stamped by `touch()` / `create()` on the session-id callback from the system
  `init` message (`sdk-agent-adapter.ts:2405`, `stream-transformer.ts:818-823`). That is the
  start of a run or turn, not the completion of a turn. The new comment "A completed turn is
  activity, as a resumed Claude chat records it" says otherwise.
- Provider-session chats get no per-turn stamp that I found. Their binding is saved "after every
  acquire" (`provider-session/provider-session-chat-ports.ts:152-154`), so their stored time can
  be the process start. Both the age of the old chat and the "newer chats worked after that"
  count (`chat-carry-over-transcript.ts:248`) rest on this field.
- A Codex turn that fails or is interrupted does not stamp either (the `completed && !error`
  guard in `codex-chat-turn-stream.ts`).
- Fix: reword the comment (for example "A completed turn is activity; without this the time stays
  at the thread save") and add the provider-session and failed-turn cases to `## Limits`.

## Minor issues

- `chat-carry-over-host-facts.ts:15`: "the switch goes on without it after it" is garbled. The
  bound also covers `sessions.get`, not only the chat list.
- `context.md:24`: "The prompt says the time now" is not unconditional. `Time now` is printed
  only inside `activityLines` (`chat-carry-over-transcript.ts:242`), so a missing record, an
  unusable `lastActiveAt` or a failed `get` leaves the prompt with no date, while the
  instruction (line 64) still refers to "its last activity". Either print the time whenever
  facts exist, or state the condition.
- `chat-carry-over-transcript.ts:248`: "worked after that" claims more than `lastActiveAt`
  shows. Lane linking, child marking and a process start also set it. "had activity after that"
  would be accurate.
- `chat-carry-over-transcript.spec.ts:407-445`: the `agent-message` and `cross-session-message`
  forms that `parseLaneEnvelope` also accepts have no case here. The shared parser is presumably
  tested on its own, so this is a small gap.

## Five style questions

1. **What breaks in six months?** A new runtime that never bumps `lastActiveAt` silently gives a
   wrong age and count (`chat-carry-over-host-facts.ts:85-95`). Nothing enforces the stamp.
2. **What would a new team member misread?** The comment at `session-metadata-store.ts:2547`, as
   above. They could also read `lastActiveAt` as "last completed turn" for every runtime.
3. **What does this cost to maintain?** Little. One reader function, one optional source on an
   existing interface and one label. No new abstraction.
4. **Where is it inconsistent?** Nowhere material. `readActivity` follows `readGitFacts`
   (deadline, `onFailure`, degradation-audit comment). Envelope detection reuses the shared
   parsers instead of a second regex (`chat-carry-over-transcript.ts:137`).
5. **What would I do differently?** Print `Time now` independently of the activity fact, since
   the missing date was cause 1. The rest of the shape is reasonable.

## File-by-file

- `chat-carry-over-host-facts.ts`: 8/10, 0 blocking, 0 serious, 1 minor. Optional fact, bounded,
  never rejects; keeps the age when the list fails. Only names are kept out, as D1 says (lines
  90-105 return a count and a time).
- `chat-carry-over-transcript.ts`: 8/10, 1 minor. Times are UTC and host-independent; the prompt
  text is clear and does not start with `/`.
- `chat-carry-over.service.ts`: 9/10, no findings. The `Pick` is widened by exactly the method
  used.
- `session-metadata-store.ts`: 7/10, part of the moderate issue. The one-field change sits
  inside the existing queued write.
- The four spec files: 8/10, 1 minor. They assert output text, counts and failure paths, use
  fake timers or fixed UTC values, and depend on no time zone. The Codex spec's `win` branch only
  picks fixture paths. Each main behaviour (the stamp, the activity lines, the label) has an
  assertion that the old code could not satisfy. The unrelated-line reformatting in the
  host-facts spec is Prettier output.
- `context.md` / `task.md`: causes 1-3 match the code. Cause 4 (41 refusals, the incident times)
  and the statements about other branches cannot be checked from this diff.

## Pattern compliance

| Rule | Status | Evidence |
| --- | --- | --- |
| Library barrels, no deep imports | PASS | `chat-carry-over-transcript.ts:8-11`, `chat-carry-over-host-facts.ts:6-9` |
| No new `vscode-core` leak of substance | PASS | only the existing type import of `GitInfoService` |
| Type safety (no new `as any` / `@ts-ignore` in source) | PASS | tsc and eslint clean |
| Commit subject and scopes | PASS | `fix(rpc-handlers,agent-sdk): ...` |
| Comments true in code | FAIL | `session-metadata-store.ts:2547` |

## Maintenance debt

- Introduced: a prompt fact that depends on how each runtime stamps `lastActiveAt`.
- Retired: agent reports shown as user words; Codex chats with a stale stored time.
- Net: lower.

## Verdict

- Recommendation: APPROVE (APPROVED). The moderate and minor items are wording and documentation
  fixes, worth making before the push.
- Confidence: MEDIUM. The per-turn timing of the Claude `init` message comes from SDK behaviour
  I did not verify in this repository, and tests were not run.
- Key concern: the limits understate how approximate "last activity" is outside Codex.
- A 10/10 version would: state the per-runtime meaning of the time, always date the prompt, and
  fix the two comments.

## Re-review at a3c0728bda

Scope: `c0752c2d91..a3c0728bda`, and the branch against `9250531292`.

Checks, under the verify lock: `prettier --check` clean; `eslint` 0 errors, 3 warnings
(`max-lines` on two oversized files, one non-null assertion in
`provider-session-chat-adapter.spec.ts:482`); `tsc --noEmit` clean for the lib and spec configs
of `rpc-handlers` and `agent-sdk`; Jest on the six changed spec files, 382 of 382 passed.

**Verdict: APPROVED** (8/10). 0 Blocking, 0 Serious, 0 Moderate, 3 Minor.

### Earlier findings

| Finding | State |
| --- | --- |
| Activity meaning per runtime | Resolved. Codex stamps on usage and turn-time writes; provider sessions stamp through `recordActivity` on turn idle; the wrong comment is gone; `## Limits` states the Claude meaning |
| Garbled timeout comment | Resolved |
| `context.md` "says the time now" | Resolved; the condition is stated |
| "worked after that" | Resolved ("was / were active") |
| No `agent-message` / `cross-session-message` cases | Resolved (`chat-carry-over-transcript.spec.ts`, both forms) |

The statement in `## Limits` about the stored times on the real database cannot be checked from
the repository.

### New parts

- The port method sits on the existing identity port, and the host binds it to `touch`. The
  failure path is logged and does not affect the turn, and a test covers it.
- The origin is read before redaction and kept as a narrow union; a test shows why the order
  matters. The comment about joined user turns matches
  `session-history-reader.service.ts:1065-1077`.
- The new tests assert behaviour and would fail without their source change (by reading). They
  use fixed or mocked times.

### Open findings (all Minor, none blocks the push)

- `chat-carry-over-transcript.ts` (`AGENT_TAG_PATTERN`): repeats the four envelope tag names and
  the "Another Claude session" preamble of `libs/shared/src/lib/utils/lane-envelope.ts:115-133`.
  A new envelope kind added there would be labelled `User:`. A shared exported tag list would
  remove the drift. The nested ternary for `envelopes` in `agentOrigin` is also hard to read.
- `provider-session-chat-ports.ts` (`recordActivity?`): optional although the one production
  binding always provides it, so a later host can omit it silently. Also, both specs mock the
  write, so nothing runs `touch` on a stored provider-session row through the guards of
  `_saveInternal` (`session-metadata-store.ts:2600-2640`). By reading, the session view passes
  them; a failure would only log a warning.
- `chat-carry-over-host-facts.ts:119-122` (`isBotChat`): the same predicate as in
  `rpc-handlers/src/lib/bots/bot-session-ownership.guard.ts:179`. Two uses, so leaving it is
  acceptable.
