# Remote machine sessions in the normal chat window

## User request (2026-12-22)

"Why not I am able to start a session on a machine from our normal chat window? Why I have to deal with it in our machine's
tab?" The user finds the Machines tab chat old, without the features of the normal chat, and without any way to change the
permission. The user then approved writing a plan for the first version, and wants to approve that plan before any code.

## Proposal the user accepted for planning

- A "Run on: This PC / <machine>" choice on the normal new-chat screen.
- First version: remote sessions open in normal chat tabs, with model and permission mode chosen per session.
- Later: images, file links, changes view, Codex sessions.
- The Machines tab then only adds and manages machines.
- Both computers need the new Ptah version. This must not hold up v2.1.5.

## Facts found before planning (verify against code)

- `session.start` in `libs/worker-protocol/src/lib/methods.ts` takes only workspaceId, prompt and name. `session.continue` takes
  sessionId and prompt. `permission.respond` allows only allow or deny.
- Remote turns use the worker machine's saved autopilot level (`libs/backend/worker-host/docs/worker.md`,
  TASK_2026_2375_45be). Unanswered permission requests are denied after 60 seconds.
- The profile's permission ceiling (yolo, auto-edit, ask) is saved but not enforced in 2.1.4.
- `libs/frontend/chat` and `libs/frontend/chat-state` have no `machineId`. Remote sessions have their own UI and event reducer in
  `libs/frontend/machines-ui`.
- The worker drives Claude sessions only.
- TASK_2026_858_f7b9 criterion 3.3 already asks for remote sessions to show output, tool calls and permission requests the same
  way as local ones.
- Memory records a rule for the separate remote browser access feature: a remote device can never select yolo.

## Real setup for validation

local-pc (controller) and remote-pc (Ubuntu 26.04, Ptah 2.1.4 worker), paired with the Remote / VPS profile.

## Program relation

Follow-up to TASK_2026_858_f7b9 (remote workers).

## Strategy

- FEATURE, depth Full. Flow: plan (requirements and parity inventory) -> cross-side review -> Gate 1 (user) -> design and
  prototype -> review -> Gate 1.7 -> architecture -> review -> Gate 2 -> batches.
- Gate 0.1: lanes enabled (no stored preference; codex has confirmed room at 44% weekly). Approval mode: `user` for Gate 1,
  because the user asked to approve the plan before any code.

## Phases

| Phase                                                | Task ID             | Pull request | State                                                                                                                   |
| ---------------------------------------------------- | ------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| PR 1: foundation, dormant (13 batches)               | TASK_2026_2589_2d61 | #2003        | merged                                                                                                                  |
| PR 2: host contracts through C1, dormant (7 batches) | TASK_2026_2589_2d61 | not opened   | local branch `feat/remote-chat-pr2`; Claude and Codex reviews done, fixes reviewed; preflight, then ready; no push word |
| PR 3: picker and remote chat UI (16 batches)         | TASK_2026_2589_2d61 | not opened   | not started; blockers in `batches/C1.md` open items 7 and 9                                                             |
| PR 4: cleanup and upgrade notes (1 batch)            | TASK_2026_2589_2d61 | not opened   | not started                                                                                                             |
