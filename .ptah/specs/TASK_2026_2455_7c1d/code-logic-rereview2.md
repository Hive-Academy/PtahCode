# Code-logic re-review 2 (uncommitted fix round, <worktree>)

Verdict: APPROVED. No Moderate defect found. One Minor note.

Scope: command-center-voice.service.ts, command-voice-loop.ts (diff only). Specs read for intent.

## Checked paths (no defect)
1. Workspace change (service.ts:187-205): `previousWorkspace` starts from
   `tabs.activeWorkspacePath`. The effect reads `activeWorkspacePath$`. Both come from the same
   partition (tab-manager.service.ts:914-919). The first run compares equal values, so it does not
   end voice. A same-workspace re-run gives `switchedWorkspace === false`.
2. Stop during mic start (loop.ts:590-596, 599-601): `cancelPendingStart` raises `captureEpoch`,
   clears `starting`, and stops `pendingStream`. The `getUserMedia` wrapper (loop.ts:484-492)
   stops a stream that arrives after the epoch changed. The `finally` (loop.ts:522) clears
   `pendingStream` only for the current epoch. A newer start cannot lose its own stream.
3. Old `openCapture` promise: the `finally` guard `this.starting === starting` stops it from
   clearing a newer start. After `capture.start()` the old epoch hits the existing check at
   loop.ts:524 and stops the capture.
4. `releaseDevice` while the capture is already open: `starting` is null, so it only raises the
   epoch, as before. A call inside the open path still closes the capture.
5. endVoice reuse path (service.ts:504-507): `active()` is false while a start is pending
   (`this.active` is set only after the capture opens), so `cancelPendingStart` runs. It does
   not touch an open capture.
6. Typed send guard (service.ts:480-496): a fresh tab has `sessionId` null before the send, so
   the `!sessionId` branch allows arming. A same-tab, same-workspace reply keeps the generation.
   No false disarm for a legitimate typed reply.
7. Provider refresh (service.ts:363-371): readiness is kept while `active()`. It is reset only
   when voice is inactive.
8. PTT (loop.ts:984): `cancelPendingStart` is a no-op when `starting` is null. This matches the
   old condition. Normal listening and PTT start are unchanged.

## Minor
- M1 (Minor) service.ts:190-205: the effect also fires on a null to path workspace transition at
  startup. Scenario: the app resolves the workspace after the service is built. `endVoice()`
  runs once with no active voice. It raises `voiceGeneration` and calls `voice.exit()`. This
  only resets idle state and does not open the mic, so there is no user impact. Optional: skip
  when `previousWorkspace === null`.

## Not verified
Tests were not run (read-only review, no nx/verify).
