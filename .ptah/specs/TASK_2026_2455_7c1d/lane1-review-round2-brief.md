# Lane 1 — fix round 2 (CodeRabbit findings on PR #1785)

Worktree: this repository checkout (work only here). Do not commit or push. Do not run `npm run verify` or `nx`.
Run only focused checks:
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
- `npx eslint <changed files>`

Electron is the priority host. Keep the existing behavior (decisions C1-C8 in `decisions.md`) unless a finding below says otherwise.
The full comments are in `.ptah/tmp/pr-comments.md`. Verify each finding against the current code. Fix only the ones that are still valid and say which you skipped and why.
Keep each change minimal. Add or extend a spec for each fix.

Files: `libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts` (and spec), `.../voice/command-voice-loop.ts` (and spec). Do NOT edit `command-center-projection.source.ts`.

## Fix these (all in the voice service unless stated)

1. **Workspace change with a pending session list (Major, privacy).**
   The shutdown effect (about lines 186-198) relies on `trackWorkspaceBinding`. If the session list is still loading, it returns the pending request and the old root is not unmarked. The mic stays open until the refresh settles.
   End voice when the workspace changes, independently of session-list loading. Keep the existing behavior for navigation inside the same workspace.

2. **Status context from the stale store (Major).**
   The Status provider (about lines 204-216) reads nodes from the root store. After viewing session A with voice off, the store still holds A's nodes. `requestStatus()` then sends A's node IDs and states in B's request.
   Read the current computed projection once. Use its nodes for both the states and the ages.

3. **Refresh failure marks a working session unavailable (Minor).**
   In `open()` (about lines 345-366), a failed provider-config refresh sets readiness to `false` even while voice is active.
   On a refresh failure while voice is active, keep the last confirmed readiness. Still apply successful responses, including ones that say a provider is no longer ready.

4. **Reply arming bound to the wrong voice session (Major).**
   Send a command on A, navigate away, press Stop before the send acknowledgment, start voice on B. A's acknowledgment arms B's loop and records B's tab ID.
   Before arming, check that the voice generation and the binding still match the session that sent the command. Still return success when the coordinator accepted the message, even if that voice session has ended.

5. **`endVoice()` reuses an old shutdown and does not invalidate a new start (Major, privacy).**
   Stop, then start again before the old audio context closes. If the marked tab resets while the new start is pending, `endVoice()` (about line 489) returns the old shutdown promise because voice is not active yet. The pending start can open the mic after the reset.
   Invalidate the current start (capture epoch) before returning the existing shutdown promise, or dedupe shutdown by capture generation.

6. **Stop while the mic is still starting (Major, privacy) — `command-voice-loop.ts` (about line 533).**
   While the audio worklet loads, the browser can already hold the mic, but `this.capture` is set only after startup finishes. Stop clears presence and returns without stopping that stream.
   Make the pending capture cancellable. Stop the tracks that are already acquired. Stop any tracks that return after the cancel. Keep `onCaptureOpened` only for starts that complete normally. Check `pcm-capture.ts` (about lines 44-67) for how to expose the stream or a cancel handle.

## Skip (report only)

7. "Provide an End voice control on the Command Center page" (dock). This is a product and UI decision (the parent decided Stop lives in the navbar indicator, hidden on the page). Do not change the page template. Do not change anything for this finding.

## Report

Write `.ptah/specs/TASK_2026_2455_7c1d/lane1-round2-report.md`: per finding, fixed or skipped, the reason, the files, the specs added, and the focused check results (exact commands and counts). Use `<worktree>` and `<repo>` placeholders, never absolute home paths (a CI privacy guard rejects real user names).
