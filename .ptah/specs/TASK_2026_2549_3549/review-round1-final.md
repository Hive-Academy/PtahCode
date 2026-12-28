# Final review of round 1

Verdict: NEEDS_REVISION. 1 blocker, 3 majors, 4 minors. Score 5/10.

Base: fixed copy `/tmp/pi-review-r1` against HEAD `78bc0c06bb`. Method: reading, plus one bundled script (no repo change) that ran the real `buildPiPrompt`, `serializePiFirstRequest` and `buildPiCatalog`. No Jest, app or model. Pi files are in `apps/ptah-electron/src/di/pi/`.

## Blocker

### B1. A local Pi chat does not open when a few skills are enabled (measured)
- Code: `pi-prompt.ts:15` (`small: 2500`), ceiling `2500 / 1.3 = 1923` tokens, and the throw at the end of `buildPiPrompt`. Only memory is dropped on overflow. Skills, rules and role are not. `pi-settings.ts:295` gives every local connection the `small` profile, whatever its window.
- Cause: `AskUserQuestion` and `TodoWrite` are now direct tools, and the core text and the reserve grew. This added about 390 tokens. The limit did not change. The section budgets alone add up to 820.
- Input: this repository's CLAUDE.md, window 32,768, output 4,096, small profile. Each skill has a one-sentence description. The identity text is always in the role (`provider-session-start-options.ts:43,142`).

| Skills | HEAD, no role (OpenAI / Anthropic body) | Round 1, no role | Round 1, identity role |
| --- | --- | --- | --- |
| 0 | 1448 / 1391 | 1843 / 1776 | 1903 / 1836 |
| 1 | 1493 / 1436 | 1888 / 1821 | THROW +25 / 1881 |
| 2 | 1512 / 1455 | 1907 / 1840 | THROW +44 / 1900 |
| 6 | 1588 / 1531 | THROW +60 / 1916 | THROW +120 / THROW +53 |
| 40 (7 fit) | 1607 / 1550 | THROW +79 / THROW +12 | THROW +139 / THROW +72 |

- Result: "Pi cannot fit the chat instructions. Check the model window and prompt profile." (`pi-composition.ts:566`). New and resumed chats both fail. The user cannot change the profile. The window has about 26,000 tokens free, so the refusal is wrong. A role longer than its budget is shortened to its marker, which moves the failure by one or two skills only.
- Why the tests pass: `pi-prompt.spec.ts` counts a prompt without rules, role or skills. The reported 1,688 and 1,750 are that empty case.
- Smallest fix: raise the small limit to 3,300. All budgets full then need about 2,450 x 1.3 = 3,190. If 2,500 must stay, drop skill lines, then rules, until the request fits. Add a spec with rules, identity role and 40 skills.

## Majors

### M1. A typed slash command can silently raise the mode of an open chat
- Code: `chat-slash-command-router.service.ts:413-425` sends the command through `resumeSession` without `permissionLevel`. `provider-session-chat-adapter.ts:341` then sets `refreshInheritedPermission: true`, and `provider-session-session-controls.ts:283-303` applies the saved default. A normal message uses `sendMessageToSession`, which does not refresh.
- Path: Pi chat A starts in ask, and its chip is never used, so the mode is inherited. The user sets Full Auto in chat B, which also saves the default. Chat A still shows "Manual" (`autopilot-state.service.ts`, level per session). The user types `/my-command` in A. Pi A changes to YOLO, and shell, lane and child calls run without cards. The chip still shows "Manual", because it reads the host again only when the session changes or the popover opens.
- Result: decision 45 is broken in the unsafe direction.
- Smallest fix: `refreshInheritedPermission: !slash.userTypedSlash && config.permissionLevel === undefined`. Add a spec: saved default changes to yolo, then a typed command in an open ask chat keeps ask.

### M2. The approval card does not show the values that the host resolved
- Code: `pi-gate.ts:304-311` puts the values in `input`, and `provider-session-approval-presentation.ts` passes them as `toolInput`. `permission-request-card.component.ts:446-475` knows only the `command`, `file_path` and `pattern` shapes. For all other cards it shows the first 50 characters of the title. No renderer file reads `chatMode`, `effectiveMode` or `separateLaneSpending`.
- Path: in ask mode Pi calls `ptah_session_start`. The card shows only `ptah_session_start`. The tool row above it shows the model's own arguments. The resolved mode, provider, default model, folder, network and separate spending appear nowhere. The same holds for the mode of a resumed or messaged lane. File cards from Pi use `target`, so they show only `edit` or `write`.
- Also: when the card is not matched to a tool row (`unmatchedPermissionsForTab`), nothing but the tool name is visible, also for a web fetch or a lane.
- Result: the user approves values that he cannot see. Decisions 19 and 30 and `implementation-plan.md:203-204` ask for them on the card. The binding in the host is correct.
- Smallest fix: in the card, render the scalar fields of `toolInput` as a key and value list, with full text, when no known shape matches. If the renderer must not change, put the mode, model, folder and network in the title and lift the 50 character cut for provider-session cards.

### M3. A mode change does not reach running lanes and child sessions
- Code: `pi-composition.ts:324-341` changes the revision, stops running tool calls and replaces the bridge. `provider-session-composition.ts:829-850` tells only the Pi runtime. Nothing in `session-spawner.service.ts` or `agent-process-manager.service.ts` follows a parent mode change.
- Path: a YOLO chat starts a YOLO child or lane. The user changes the chip to ask or plan. The child and the lane continue to edit without a card. In plan mode Pi cannot stop them either (`pi-gate.ts:31`). The user must stop each one.
- What does work: a waiting lane or child start is refused (lease, `mode-changed`), and a new message to a child with a higher mode is refused (`pi-gate.ts:141`).
- Result: this does not meet decision 45 as written ("its lanes and its child sessions"). It is the same behavior as for a Claude parent.
- Smallest fix: on a lower mode, lower each live child that this chat owns through its adapter, and show which lanes keep their mode. A CLI lane cannot change its mode after launch. If this is not wanted now, correct decision 45 and tell the user. This is a scope decision for the coordinator.

## Minors

1. A mode change cancels an open question card, a web fetch and a command that is being expanded. All use `live.controller.signal` (`pi-composition.ts:409`, `:658-670`). A change from ask to YOLO while a question is open loses the question, although an answer grants nothing. Fix: use only `op.signal` for operations of kind `read`.
2. After a mode change on an open card, the model reads "The tool failed. Check its arguments" (`pi-gate.ts:299`, `pi-tools.ts` `refusal.failed`). Fix: reject with a `PiGateRefusal` that says the permission mode changed and the call can be repeated.
3. Image chats fill the journal early. A turn with 512 KiB of images stores about 700 KB, and the file cap is 16 MiB (`pi-history.ts:68`), so the history is full after about 20 such turns. Compaction does not free file space. The refusal text is clear. Fix: tell the user in the image hint, or accept and record it.
4. A small race while a saved chat reopens: `prepare` reads the saved mode, but the chat gets its record only later in `open`. A chip change between them is saved, but this open uses the old mode. The next chip read shows the true mode. Not reproduced.

## Answers to the brief

| Item | Result |
| --- | --- |
| 1. Fix lanes | Echo guard: one ordered channel, the stale tail is gone (`pi-consent.ts:85-131`). Image refusal comes before admission, with its text. Crash order of the model change: not traced again. Child generation is now per tab ID and ends on removal (`session-child.registry.ts:160-172`). No new break found in the parts that I read. |
| 2. No guard passed | No change found for Claude. The query function is returned unwrapped, and `markActive` moved only behind synchronous code. Codex: the open chat now always holds the wrapper, also with native admission. The wrapper has every member of `CodexContext`, skips the payer check as before, and `markUnsupported` maps it back. The guard key is absent, not `undefined`, so the new error branch in `codex-chat-turn-stream.ts:595` stays off. |
| 3. Mode linkage | The normal path works: chip, `config:autopilot-toggle`, native controls, adapter, `permissionChanged`. An open card is withdrawn and the call fails. A waiting start is revoked. A new chat, a resumed chat and a chat after an app start use the saved mode, and the chip reads the live mode. YOLO shows no approval card, auto-edit lets file edits pass, plan allows only reads. Gaps: M1, M3, minors 1, 2 and 4. |
| 4. Header and settings | The card is offered while Pi is off (`provider-session-composition.ts:974-976`), so the settings blocker is fixed. The Pi model list returns only the saved model. Header: report and result guards read, no defect found. |
| 5. Tokens | See B1. The first request fits the 32,768 window easily. The 2,500 limit is what fails. |
| 6. Long URL | In the normal case yes: the tool row above the card is open and shows the first 120 characters, starting with scheme and host, with a "more" button. A login part in the URL is refused. The card itself shows only "WebFetch" (M2). |
| 7. Pi while off | Not offered. The off status is not installed and not signed in, so `configured` is false and `main-agent-options.ts:85` filters it. The host does not admit the profile without a generation (`provider-session-composition.ts:678-679`). If Pi was the selected provider before it was turned off, it stays listed as the current one, not eligible. |
| 8. Images | Replay checks count, size and format again. After compaction only kept entries count toward the 4 MiB request limit (`pi-history.ts:894`, `activeImageBytes`). The largest image entry (about 700 KB) fits the 1 MiB record cap. See minor 3. |
| 9. Lane lease on idle close | It is kept on purpose (decisions 29 and 33): the chat record stays and the state stays `valid`, also after a model change. Stop, tab close, a mode change, a crash and turning Pi off end it. The model grant and the worker are released on idle. |

## Not checked

- The running app, a real model, both themes, and the approval card on screen.
- The specs of the fix lanes were not read, except `pi-prompt.spec.ts`. No Jest run.
- The crash windows of the model change, the usage ledger and billing changes, `ptahCliId` lanes in the registry, and the full diff of `session-spawner.service.ts`.
- Whether a workspace value of `autopilot.*` can differ from the default that the chip shows before the first message. This is shared code and not part of the diff.
- The script used example skill texts and a stand-in for the `vscode` module. The exact number of skills that fails depends on their descriptions.
