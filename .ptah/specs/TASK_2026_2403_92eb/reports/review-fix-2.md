# Review fix 2 — NR-01..NR-04 (code-logic-re-review.md)

All paths are under `libs/frontend/command-center/src/lib/voice/`.

| id | change | test |
|---|---|---|
| NR-01 | `undoCancel` returns early while `micState() === 'sending'` and keeps `cancelled`, so Undo can be retried after the send settles (`command-voice-loop.ts:834-836`). | `command-voice-loop.spec.ts:483` checks that Undo during a pending submit leaves generation and revision unchanged, the send runs once, the draft clears, and Undo after the send restores the cancelled text. |
| NR-02 | `finishDraft` now delegates to a private `startFinish(auto)` that records the run's result (`command-voice-loop.ts:704-727`). `releaseParkedClips(previous)` starts the hands-free auto-finish only when the previous result was `'sent'` or `'empty'` (`:730-739`). An auto-started finish does not show `'Nothing to send yet.'` (`:767`). The existing check after `settleInFlight()` that the text is non-empty still controls the send. | `command-voice-loop.spec.ts:504` (parked clip transcribes to noise: no send, no toast, still `hands-free-listening`); `:523` (previous result `'failed'`: kept draft plus parked clip, no automatic resend). |
| NR-03 | The finish `.finally` releases the device (`releaseDevice()` nulls `capture` synchronously) before it settles out of `'sending'` when the mode is not hands-free (`command-voice-loop.ts:719-723`). This covers both generation early returns and a throw. | The CCV-03 spec (`command-voice-loop.spec.ts:467-482`) now asserts `micState === 'idle'`, `capture === null` and one `stopVoiceLocally` call. |
| NR-04 | `SubmitWindow.discard()` now calls `close()`. It drops parked clips, resolves `settled()` and ends the span (`submit-window.ts:46-49`). | `command-voice-loop.spec.ts:541` (after `discard()` the window is not open, a late clip is not parked, `settled()` resolves and `close()` returns `[]`). |

Before these fixes, each new assertion would have failed: Undo moved the generation, the
auto-finish showed the toast or sent again, `capture` was still set, and the window stayed open.

## Checks (focused, run from the worktree root)

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath .../voice/command-voice-loop.spec.ts .../integration/voice-turn-loop.spec.ts .../components/command-center-page.component.spec.ts`: 3 suites and 103 tests passed (`.ptah/tmp/review-fix-2-jest.log`).
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `npx eslint` on `command-voice-loop.ts`, `command-voice-loop.spec.ts` and `submit-window.ts`: 0 errors and 1 warning. The warning is the existing `max-lines` warning on `command-voice-loop.ts` (818 lines, 801 before).

`narration-draft.ts` was not changed.
