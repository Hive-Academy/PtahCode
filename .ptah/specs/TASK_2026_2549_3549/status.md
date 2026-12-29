# Status: TASK_2026_2549_3549

Branch `feat/pi-native-harness`, local only. Next: real-model run, after the "release check complete" message and a confirmed quiet period of the Command Center session.

Open before any push: stop during an answer, switch-off during an answer, then one complete live chat on the final build, and the review of the whole diff.

Conditions of the real run: the user starts Unsloth. No test or build next to the model. `live.sh` checks the free memory before the load and unloads the model when it falls below the limit.

## Side fault 1 (first priority): an app save can lose an outside edit of settings.json

File: `libs/backend/platform-core/src/file-settings-manager.ts`.
- `set` (line 244) and the batch write (line 302) write the whole last known image plus the changed key.
- An outside edit reaches that image only after the watch event and a 50 ms wait (lines 43, 620, 654, 716).
- `persistImage` (line 847) does not read the file again, so the old values replace the edit. The later reload sees no difference (lines 706 to 712) and reports nothing.

Steps, reproduced with a temporary test on 2026-12-20:
1. File: `a.x = 1`, `b.y = 1`. Create the manager and call `enableCrossProcessWatch()`.
2. Write `a.x = 2` to the file from outside.
3. Call `set('b.y', 2)` at once. The file then has `a.x = 1`: the edit is lost.
4. With 200 ms between steps 2 and 3, `a.x = 2` stays.

Direction: read the file again in the write queue and merge outside changes before the write. An edit of the same key needs a rule. Two processes that save at the same time need the same care.

## Side fault 2: a Codex chat keeps its old tab

Found by reading the code. Not reproduced in the app.
- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts:824-827` stores the tab that opened the chat. Nothing updates it.
- `apps/ptah-electron/src/di/codex-session-binding.ts:53-54` resolves the tab from that stored value.
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:774,778` sends streams and notices to it.
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-event-callbacks.ts:66,73` keeps the tab in its callbacks.

Steps to confirm: start a Codex chat, wait for the answer, close the tab, open the chat again from the history, send a message. Expected fault: the answer does not show in the new tab. The same steps failed for Pi before commit `71c42ffe79`, which shows a possible design.

## 2026-12-21: user's live test and merge of main

- First real-model chat by the user: two turns completed, `read` and `bash` worked in YOLO mode. The third turn failed at the output limit of 4,096 tokens (test profile setting), once in the middle of a `write` call.
- The tool calls of that turn vanished from the chat view. Very likely cause: `STREAMING_EVENT_CAP` (5,000) in `libs/frontend/chat-types/src/lib/chat-types.ts` evicts the oldest events first, also `tool_start`. The log shows that the cap was reached. The journal kept all tool calls. The Pi worker now groups text for 100 ms, so one token is no longer one update.
- Side fault 3 (shared, all providers): the cap itself still evicts tool calls before text. Needs its own task.
- Open: Pi refuses the effort level that the app sends with each follow-up message (`chat:continue`), logged as an error. The chat continues.
- Model load: with the lookup table on the SSD (`load_mode: mmap`, `--lazy-mode on`), available memory fell by about 2 GB with the app open, not 23 GB.
- Merged `origin/main` e81374ba2c. The worktree had no `.husky/_`, so earlier commits here ran no hooks. The privacy guard and lint were run on all changes afterwards and passed.

## Side fault found in round 1 (own task later)
After a reload of the window, an open question card does not come back in any chat (Claude, Codex or Pi): the host can list open questions (`chat:pending-questions`), but no code in the renderer asks for them. Join: `T/round1-chat2-report.md`, "Joins". In a Pi chat the user presses Stop to continue.

## Side fault found in the live test of 2026-12-22 (own task later)

A click on an approval card can be lost while the card moves (shared chat code, all providers). When the
approval request arrives before its tool row, the chat shows the card in the unmatched banner
(`libs/frontend/chat/src/lib/components/templates/chat-view.component.html:260-268`, `animate.leave`).
When the row arrives, the card moves into the row (`tool-call-item.component.ts:115-121`). A click on
the leaving banner reaches no handler: the card stays, the host gets no answer, and after 60 s it
declines the request. A second click on the row card works. Seen with the real local model (slow
start of the tool call), about 1 of 3 runs before the test clicked only the row card. Possible fix:
no pointer events on a leaving banner, or keep the banner until the user answers.

## Live test of 2026-12-22 (real local model, `L/live.sh`)

- Fixes: the chat now shows the reason of a turn that fails after output (Codex review = Approve);
  the live test clicks only the tool-row card, counts an output-limit stop in the newest turn as a
  model failure, and sizes the output limit by the window.
- Last full runs: one run passed all 11 steps. Over all runs every step passed at least once; leaks
  and exit passed in every run. Model failures seen: output limit reached in `stop` and `disable`.
  One `disable` run ended normally before the switch took effect (model timing).
