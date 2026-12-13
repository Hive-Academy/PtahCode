# Context

Phase 2 of the Command Center voice work. Phase 1 (spoken layer) merged as PR #1777 (TASK_2026_2453_5d2b).
Branch: feat/command-center-voice-persistent, worktree .claude-worktrees/voice-persistent (from origin/main cbebb27f31).

## User request (from the parent session)
Voice keeps working (listening, the turn, speaking) when the user moves to the chat tab, the settings page
or any other view. Today voice is tied to the page:
- command-center-page.controller.ts: an effect exits voice when the marked tab changes; the page destroy
  calls `page.exit()`; the voice loop (CommandVoiceLoop), CommandCenterStore and the session coordinator are
  provided by CommandCenterPageComponent `providers` (page scope), so destroying the page ends them.
- The TASK spec also revokes clips on navigation.

## Expected design (to confirm in the plan)
1. App-scoped (providedIn root) service owns CommandVoiceLoop, its playback queue and the turn-boundary
   wiring. The page only binds to it. Navigation no longer calls voice.exit().
2. Voice ends only on an explicit action: Stop, Mute, the user closing the Command Center tab, the marked root
   session ending, or app quit. Switching the marked root re-targets voice: decide whether it exits or follows
   (log in decisions.md).
3. Privacy: while voice is active and the Command Center page is not visible, show a persistent global
   indicator (app shell or title bar) with mic state and one-click Stop and Mute. The mic must never stay open
   without a visible indicator.
4. Turn-boundary detection must not depend on page effects. The pulse subscription moves into the service.
5. Tests: navigate away and back while speaking continues; while listening the transcript is still sent; Stop
   from the global indicator; page destroy does not exit voice; closing the Command Center tab exits voice
   and releases the mic.

## Process
Same rules as phase 1 (CLAUDE.md): worktree, scoped checks only, CLI lanes run focused checks only, independent
review by a different family, commit, push in background, PR against main, watch CI. Electron is the priority host.
Report the plan to the parent session before implementation lanes start. Do not merge.
