# TASK_2026_2688_0938 — G22: the voice agent answers first, then delegates

Program G28, PR 2. The plan and evidence are in TASK_2026_2685_0aac (same branch). The user
approved G22 as "always on in the Command Center, a switch in chat".

## Problem

- The Command Center orchestrator rules say "delegate", but they do not say "answer, delegate,
  end the turn".
- While a turn runs, a newly spoken message waits for that turn to end. Its arrival also drops
  the spoken answer of the running turn. Long turns therefore make hands-free voice feel deaf.
- The fix: short turns. The agent answers first in one spoken sentence, hands longer work to
  child sessions or lanes, and ends its turn.

## Spec

1. **Command Center, always on** (`libs/frontend/chat-state/src/lib/command-center-persona.ts`,
   `COMMAND_CENTER_ORCHESTRATOR_RULES`, plus `COMMAND_CENTER_SPOKEN_FORMAT` as changed by #2195
   if this branch has it; otherwise keep the edit small and mergeable):
   - The first output is one short spoken sentence: the answer, or what will happen.
   - Work beyond the existing "about 5" read-only lookups goes to `ptah_session_start` or
     `ptah_agent_spawn`. Then the turn ends. The agent never waits for a lane or child inside
     its turn; it reports when that work's notice arrives. G21 (one notice per event) owns the
     single delivery; do not touch it.
   - Before a costly delegation, the agent says ONE spoken sentence that repeats the request (a
     read-back), then proceeds without waiting for a yes. Actions that always need approval
     keep the existing approval flow.
2. **Main chat: a "Delegate first" switch per tab.** It applies the same answer-first rules and
   the backend delegate-first mode of TASK_2026_2604_e0c2 (`libs/backend/agent-sdk/src/lib/delegate-first/`,
   `DelegateFirstKind = 'chat'`, `DelegateFirstMode = 'delegate-first' | 'hands-on'`). Find how a
   chat session begins in that mode (RPC, setting or tab state). Reuse it; do not build a
   second mechanism. If no frontend path exists yet, the smallest wiring is in scope.
   Default: off in chat.
3. **Conflict care.** Other open work touches the prompt-hint and session-start files: #2202
   (visual reports switch) and the branch fix/one-notice-per-event. Keep the edits there minimal
   and local, so a merge stays easy.

## Verification

- Unit specs for the persona text (key rules present) and the switch (state, persistence, RPC
  payload).
- An Electron visual check of the switch in both themes and at a narrow width; the coordinator
  runs it.

## Status

- Lane run 1: delivered. Review REVISE (2 major, 5 minor). Fix run: all 7 resolved; re-review
  APPROVE with 3 minor findings: a new non-SDK chat can show an enabled switch after its first
  send; a resume reply can overwrite a toggle that was not sent yet; a queued next-turn
  follow-up flips the gate of the running turn (accepted, noted in the PR).
- Checks: `npm run verify -- --related` (5 targets) and `-t lint,typecheck` (12 targets) for
  agent-sdk, rpc-handlers, chat-state, chat-types, chat and shared passed;
  `typecheck-templates` for the webview passed.
- Fix runs 2 and 3 (c9e6cf3f4f): a new chat records its starting provider, so the switch stays
  off for a non-SDK chat after its first send; an unbound tab always takes the provider of the
  new start and a failed start restores the previous value; a resume reply keeps an unsent
  toggle. Re-review APPROVE (one non-blocking test note). Accepted, noted in the PR: a new Pi
  tab hides the effort control until stats report `piSetEffort`, like a resumed Pi tab.
- Visual check (Electron, both themes, wide and 380 px): the switch sits after the approval
  chip. At 380 px its label wrapped the toolbar; b5798f63fc folds it with the other composer
  labels (`ptah-composer-label`), and the composer keeps its height.
- Checks on the head: `--related` and `-t lint,typecheck` for chat and chat-state passed;
  `typecheck-templates` for the webview passed.

## Follow-ups (minor, not fixed in this PR)

- A slash relaunch after a failed restart ignores the saved restart levels
  (`sdk-agent-adapter.ts`, near the relaunch path).
- A global permission toggle made while resumeSession is being prepared is not checked again.
- Selecting the same strict global level again after a failed resume is ignored.
- The level entry of a session that was abandoned after a failed resume stays until the
  process exits.
- An explicit per-chat choice now replaces the pending restart level in both directions;
  implicit inputs stay stricter-only (decision D7). Review minors left for later:
  - `activeLiveRestarts` is a second level store; fold it into `restartLevels`.
  - A toggle whose record is torn down while `setPermission` awaits is not forwarded; forward
    it whenever the toggle targets a session and has no source.
  - A toggle during the interrupt of a native (Codex or provider) session can be lost when the
    global level already matches.
  - A choice stored during an `interruptSession` that throws is discarded.
