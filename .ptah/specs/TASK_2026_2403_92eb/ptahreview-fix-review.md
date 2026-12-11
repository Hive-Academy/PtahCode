# Review: PtahCode Review fix round (PR #1682, head 554b017ad3 + working tree)

Reviewer: opencode lane 54b0c2a8 (session ses_db4954e0fffeaMknEnJytdBw3Q). The lane finished
but did not write this file; the coordinator copied its verdict from the lane output.

## Verdict

**APPROVE**: the 9 reported defects are resolved, and no blocking regression was found.

## Per finding

| Id | Result | Evidence |
| --- | --- | --- |
| 4813966800 filler filter | resolved | `isFiller` keeps all-caps tokens and `mm` after a number; specs for ER diagram, ERM schema, 4 mm, 12 MM |
| 4813966810 stale completion | resolved | `finally` acts only for the current completion; `exit()`/`cancelDraft()` retire it; spec for pending send → exit → new finish |
| 4813966816/25 lost PTT keyup | resolved | host `window:blur`, `document:visibilitychange`, `focusout` cancel the key hold without sending; Angular host bindings, no leak |
| 4813966819 PTT Retry mic | resolved | bare `start()` in PTT clears the error and goes idle; a real hold still works |
| 4813966830 hands-free pause during send | resolved | pause maps from `sending`; paused state survives the send settling; clips parked unsent |
| 4813966834 Stop work speech | resolved | `skipAll()` + `silenceSpeech()`; `stopWork()` uses it |
| 4813966840 Undo | resolved | no-op while the current draft has text or clips |
| 4813966846 send error | resolved | `editDraft()` and a successful capture start clear `sendError` |
| 4813966851 Skipped label | resolved | label survives the switch to silent; cleared by a 2.5 s timer that is destroyed on teardown |

Invariants hold: mic controls never abort work, `chat:abort` only via the confirmed Work stop,
and hands-free clips during a send stay parked.

## Findings

- **minor**: `command-mic-controls.component.ts:190-193`, `command-dock.component.ts:24-26`,
  `command-center-page.component.ts:358-360`. The mic shows as open for every hands-free
  `sending` state, including a send started while paused, when no device is capturing.
  Fix: gate it on a capture-active flag. Deferred as a follow-up (D21).
- **note**: no spec covers a key hold cancelled by blur while the capture start is still
  pending. The code is safe (device epoch), but a spec would lock it in.
