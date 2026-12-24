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

- A file whose name kept changing for three opens gave a `null` read, and the pipeline
  removed the indexed document and its review verdict. The bot review (head bafb1e052e)
  rated this Major. Fixed: the reader returns `FILE_UNSTABLE`, and the pipeline keeps the
  old copy. The same review found that the open of a pipe that replaced a file blocked; the
  open now uses `O_NONBLOCK`. Specs added for both.

## Visual check

Command Center, both themes: the question open, the question closed by itself after the
voice ended, and after a push-to-talk release (images are local only). Gaps: the real drop
notice was shown with a stand-in toast, and the composer notices were not captured.

## Review of the fix commit 0737320c9d

No Critical and no Major. Minor, recorded without change:

- The doc comment "What a surface gives the voice loop" now sits above `CaptureScope`
  instead of `VoiceSurfacePort` in `voice-surface.port.ts`.
- `setMicMode`, `pauseListening`, a cancelled draft and `closeRefusedMic` cancel a pending
  start without `exit()`. A cloud question then stays open until the user answers it. No
  microphone opens and nothing is sent.
- Test gaps: press, release, press for the new `!this.starting` term; the chat registry use
  of `scope.session`; an inactive composer in the `transcribing` state.
- After a push-to-talk release followed by Continue, the user gets no signal that the press
  was too late. The answer is kept.
- A tab switch discards the dictated audio. The notice goes through `failed`, which the
  owner of the hidden composer shows.

## Review of the reader fix 7968cba0b3

One Major, fixed: an unstable file was no longer reported, so the warning of the review
screen did not show it. The path goes to the skipped list again. Minor, recorded: the
count of documents can be lower than the number of kept documents when a file is unstable;
`FILE_UNSTABLE` is not exported from the package index; a FIFO that replaces a file is
labelled a skipped link; an unstable file is read again only by a restart of the source,
which the sync in the UI sends.
