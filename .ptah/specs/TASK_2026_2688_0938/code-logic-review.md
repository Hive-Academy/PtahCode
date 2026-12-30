# Code Logic Review — TASK_2026_2688_0938

**Verdict: REVISE** (0 blocker, 2 major, 5 minor). Score 6/10. Confidence: medium-high.

Paths are under `libs/`.

## Findings

1. **Major: the answer-first rule conflicts with the spoken-block format.**
   `frontend/chat-state/src/lib/command-center-persona.ts:9` says to start every reply with exactly one `<!-- spoken: ... -->` block of 1-4 sentences. Line 19 says the first output is "ONE short spoken sentence". Line 14 asks for another spoken sentence as the read-back. A model can write a plain sentence before the block, or emit a second block, so voice playback loses or misreads the answer.
   Fix: in the orchestrator rules, say "Open with the required spoken block; its first sentence gives the answer or what happens next. A read-back is a sentence inside that same block." Keep the chat persona's plain-sentence wording separate, and assert the CC wording in the spec.

2. **Major: the switch can show off while delegate-first is enforced.**
   The backend stores the override by session id and restores it (`backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts:466`). Fork also inherits it (`session-rpc.handlers.ts:2169`). The frontend keeps the flag only on the tab.
   - Close a delegate-first tab and reopen the session from history, or open a branch. The new tab has no flag, so nothing is sent. The edit gate stays on, but the switch shows off and the persona is missing.
   - A child session gated by the child setting also shows off. Turning the switch on and then off writes `hands-on`, which permanently lifts that gate.

   Fix: return the effective mode in the `chat:resume` result and set the tab flag from it. For child or agent tabs, show that state or hide the switch.

3. **Minor: a mid-turn toggle is only half applied.**
   `chat-session.service.ts:3759` calls `setMode` before the busy and idle-only checks. The running turn's gate flips immediately, even if the send is then refused with `TURN_IN_FLIGHT`. A `next-turn` follow-up also runs with the old system prompt, so turning the switch off leaves the persona telling the agent to delegate. No message is lost, a busy query is not restarted (`canRestartQuery`), and there is no restart loop because the prompts match after one restart.
   Fix: accept this and document it, or apply `setMode` only once the send is admitted.

4. **Minor: non-SDK providers only partly support the switch.**
   The provider-CLI start returns before `begin` (`chat-session.service.ts:1740`), and its continue returns before `setMode` (line 3742). `chat-ptah-cli.service.ts` reads `systemPrompt` only on the path at line 178. Codex has no SDK registry record, so a mid-session toggle never restarts it. I did not verify that Codex applies a changed prompt on continue. The switch still shows for these tabs.
   Fix: say so in the tooltip and PR, or disable the switch mid-session for them.

5. **Minor: rewind still uses the old persona function.**
   `frontend/chat/src/lib/components/templates/chat-view.component.ts:2078` passes `commandCenterPersonaFor`, so a dry run that resumes an inactive delegate-first session launches without the persona.
   Fix: use `sessionPersonaFor`, which gives the same result for Command Center tabs.

6. **Minor: tests miss the negative restart cases.**
   The only restart test covers turning the switch on.
   Add cases for: an untouched chat (no restart), a second send with the same mode (no restart), a busy query (no restart), and turning the switch off (restart with no `systemPrompt`). There is also no test for reopening a persisted session (finding 2).

7. **Minor: unneeded code.** Drop these to keep the diff small:
   - `Partial<Pick<..., 'setMode'>>` and `setMode?.` (`chat-session.service.ts:911`); add `'setMode'` to the existing `Pick`.
   - `createTab?.` and `setDelegateFirst?.` (`chat-input.component.ts:908-910`); both are required methods.
   - The barrel export of `chatDelegateFirstPersonaFor`, if nothing outside the module uses it.

## Checked and found sound

- **Untouched chats:** `delegateFirst` is omitted, the prompt is unchanged and no restart happens.
- **Command Center tabs:** no field is sent, and only the orchestrator rules text changes. Hands-on tabs are unchanged.
- **Schema and types:** the field is an optional enum, so older clients and persisted tabs stay valid. Restore drops non-boolean values.
- **Restart path:** it reuses the existing interrupt-then-resume with the same session and tab id. Like a role change, it can drop scheduled wakeups on an idle query.
- **Boundaries:** the diff adds no `command-center` import to `chat`.

## Verification and limits

- `chat-session.delegate-first.spec.ts`: 22/22 pass under the lock.
- I did not run the frontend specs, typecheck, template check or visual check.
- Parts of the diff output were truncated, mainly some spec bodies and the template spec.

## Re-review of fixes

**Verdict: APPROVE** (0 blocker, 0 major, 3 minor). Score 7/10. Confidence: medium-high. Paths are under `libs/`.

| # | Status | Evidence | Proving test |
|---|---|---|---|
| 1 spoken block | Resolved | `frontend/chat-state/src/lib/command-center-persona.ts:19`; chat wording stays separate at :22 | `command-center-persona.spec.ts:16-38` |
| 2 effective mode, child tabs | Resolved | `backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:4552-4559,4648-4677`; `session-loader.service.ts:1436-1448`; `chat-input.component.ts` hides via `isChildOrAgentTab` | `chat-session.delegate-first.spec.ts:808-849`; `session-loader.command-center-persona.spec.ts:181-208` |
| 3 `setMode` after admission | Resolved (residual below) | `chat-session.service.ts:3757-3768,3983,4041,4155,4632-4647` | `chat-session.delegate-first.spec.ts:782` |
| 4 unsupported providers | Partly | `chat-input.component.ts` `knownDelegateFirstProvider` | `chat-input.component.spec.ts:2090` |
| 5 rewind persona | Resolved | `chat-view.component.ts:2078` | `chat-view.rewind-persona.spec.ts` |
| 6 restart tests | Resolved | - | `chat-session.delegate-first.spec.ts:695-780` |
| 7 unneeded code | Resolved | required `Pick` and calls; `chatDelegateFirstPersonaFor` not in barrel | typecheck not run |

### Remaining and new findings

1. **Minor: switch re-enables on a new non-SDK chat (finding 4).** After the first send the tab has `claudeSessionId` but, as far as I traced, no `providerId`. Only resume (`session-loader.service.ts:1591`), rebind/resuming and carry-over set it. `knownDelegateFirstProvider` then returns null, so a Codex or Pi chat shows an enabled switch with the "Claude sessions only" tooltip. Fix: set the tab's provider at first send, or accept and state it in the PR.
2. **Minor, new: a resume reply overwrites an unsent toggle.** `session-loader.service.ts:1436-1448` applies the stored mode on every successful resume, including compaction, resync and passive restore loads, which send no `delegateFirst`. A user who flips the switch and has not sent yet sees it revert. Only sessions with a stored override are affected. Fix: apply only on a fresh history open, or only when the tab flag is undefined.
3. **Minor: a queued `next-turn` follow-up still flips the gate of the running turn** (`chat-session.service.ts:4155` runs once the item is queued). Acceptable; note it in the PR.

### Regressions and scope

- Untouched chats send no field and do not restart. Command Center tabs send no mode. Child and agent tabs send neither mode nor persona. I found no restart loop: resume copies `params.systemPrompt` into the record config (`chat-session.service.ts:5923`).
- Fork inherits the override (`session-rpc.handlers.ts:2169`); rewind keeps the same tab. No test covers the branch tab end to end.
- I found no out-of-spec change worth dropping for the #2202 or one-notice merge. Keep the untracked `.ptah/specs/TASK_2026_2685_0aac/` out of the commit if it is not part of this task.

### Checks

Focused Jest under the lock: agent-sdk 44/44, rpc-handlers 190/190, chat-state 12/12, chat 238/238. Not run: typecheck, lint, template check, visual check.
