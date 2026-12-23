# Review of the grant redesign: findings and judgments

An independent reviewer (a fresh Claude subagent) read commit 63df7da485 (voice) and
bafb1e052e (reader). Nothing could send speech without a valid grant. Three Major
findings were confirmed and fixed. The rest is recorded here.

## Major, fixed

1. **Push-to-talk could not answer the first cloud question.** The question was bound to
   the press epoch. The dialog took focus, the orb lost focus, the hold ended, and the
   question closed. Cause in the design: one scope served two different needs, the press
   (microphone and claim) and the question about the provider. Fix: `CaptureScope` has a
   `session` scope that only the end of the voice session closes. The question uses it, the
   claim and the microphone use the press scope. A release no longer closes the question.
2. **Composer dictation kept the microphone open after a tab change.** The scope ended the
   upload, not the recording. Cause in the design: the scope was checked only at the send,
   not at the capture. Fix: the composer closes the recording and shows a notice.
3. **A press that ended after the claim left the app-wide voice claimed.** A change in the
   start cleanup stopped the abandon call for a cancelled start. Fix: the original rule
   returns (abandon when no voice is active and no newer start exists). Spec added.

## Minor, recorded (no change)

- A question that a different question replaces counts as `declined` for the first waiter.
- Chat turn-on is bound to the request, not to the tab that asked.
- The retry of a failed clip while voice is off shows the "Voice ended" notice.
- The comment of `exit` about clips in transcription is out of date.
- The guard test scans chat, command-center and live-voice only, and literal method names.
- A Continue that comes within 150 ms after the scope ended is dropped, and the user is asked again.
- `composerScope()` raises the operation counter on each call; the callers are serialized.
- `ConfirmationDialogService` replaces any open dialog (existing behavior).
- An older binding write that fails while a newer one runs gives no message (stated in a comment).

## Reader (bafb1e052e)

- Moderate, not changed: a file whose name keeps changing for three reads, or a save done
  as delete then create, gives a `null` read. The pipeline then removes the indexed
  document and its review verdicts. The window is very small. Follow-up: keep the old
  copy of such a path.

## Visual check

Command Center, both themes: the question open, the question closed by itself after the
voice ended, and after a push-to-talk release (images are local only). Gaps: the real drop
notice was shown with a stand-in toast, and the composer notices were not captured.
