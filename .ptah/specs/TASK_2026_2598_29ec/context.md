# Context: five held review findings (PRs 1976 and 1979)

An audit of the merged pull requests 1976 and 1979 found five Major defects.
This task fixes all five in one pull request. Each defect was confirmed with a
test that fails on the old code.

| # | Defect | Fix |
|---|--------|-----|
| 1 | `FsKnowledgeSourceReader.walk()` held the bytes of every file. | `DiscoveredFile` carries `read()`. The pipeline reads one file at a time. Sorted order and the oversized report stay. |
| 2 | `setBinding` read the decision branch only from the row of the same base. | The branch comes from the row `projectBinding` reads, then from the own row. The acknowledgement stays per base. No migration. |
| 3 | `knowledge:search` used stored decision state only for an exact area name. | It uses the same `resolveForTool` as host injection and the agent tool. No area means `open`. |
| 4 | `refreshBinding` checked only the workspace root. | Read sequence plus a write-applied count guard success and error paths. `setBinding` and `setDecisionBranch` use a newest-write guard. |
| 5 | Local speech-to-text with cloud text-to-speech asked nothing. | `voicePrivacyOf` asks whenever any direction is a cloud provider. A clip check with local speech-to-text asks nothing. |
| 6 | The command center voice surface had no consent. | It asks through the same `CloudSpeechConsentService` as chat. The loop has a `beforeSynthesis` hook, and `voice:synthesize` takes `expectedProviderId`, as `voice:transcribe` does. |

## Review findings fixed

An independent review of the first four commits found these defects. All are fixed.

- Live voice sent reply text to a newly chosen cloud provider without a question. Item 6 fixes it.
- A deferred read could exceed the file size limit. `read()` is bounded and returns `null` for a file that is gone or too large.
- A cancel during the last read left removed documents in the base. The pipeline checks the cancel after each read.
- A failed second write hid a successful first write. The screen reads the host again when the last write ends.
- Late write failures replaced current errors. Only the newest write in the same project shows an error.

## Second review findings fixed

- Reply text that the queue dropped (mute, new turn) could still be sent after an old consent check ended. The queue now tells the synthesizer when a sentence is dropped, and the loop checks it before each send.
- Two writes that answered in the opposite order could leave the binding screen wrong. The screen now reads the host after the last overlapping write ends.
- A failed read could replace the error of a failed write. A read failure is now ignored when a write failed after the read began.
- A file that a link replaced after the walk could be read. The read checks the real path and opens without following a link.
- A Command Center start could take the voice from chat after the voice ended while the question was open. The start now checks it.
- A status integration test passed without speech. It has a positive control now.

## Third review findings fixed

The third review covered only the changes after the second review.

- A release of push-to-talk while the question was open could still take the voice from chat. The loop now gives `beforeOpenCapture` an `isCurrent` check, and both surfaces use it before they claim.
- A source root link that moved between the walk and the read could index files of another release. The reader keeps the real root of the walk, opens the real path, and checks that the opened file is the file that the path names.
- A dropped text could still raise a consent question during a retry. `beforeSynthesis` gets the cancel check, and `checkSpeech()` asks nothing for a dropped text.
- The read that follows a failed write no longer replaces the message of that write.
- A link that points nowhere is now in the skipped links report.

## Fourth review

A fresh reviewer (Codex, new session, no earlier findings) mapped every send of
text or audio to a speech provider, then reviewed the last commit. A second
fresh reviewer (Claude subagent) mapped the sends only. The two maps agree on
the main result. Open points are in `voice-consent-flow-analysis.md`.

Fixed in this pull request (not part of the voice consent flow):

- A save that replaced the file by rename while it opened was read as a link
  and the file was dropped. The open now starts again, three times at most.
- A folder that became a link after the open was not detected. The real path is
  checked again after the open.
- Two sites of the degradation audit in `fs-source-reader.ts` and
  `knowledge-state.service.ts` (CI job `checks`) are fixed.

## Evidence

Tests that exercise new behavior were run on the old code and failed: the
binding, consent, loop and host tests. Some new assertions are compatibility
checks (sorted order, oversized report) and also pass on the old code. The
reader tests and the pipeline test fail on the old code only through the
changed `DiscoveredFile` interface. Logs are in `.ptah/tmp/` (not committed).
Both themes were checked in the Electron app for the chat dialog and the
command center dialog. The images are not attached.

## Other paths that send speech data to a cloud provider without a question

Not changed here. They need a decision.

- The voice preview in the settings (`local-tts-panel.component.ts`, `previewVoice()`) sends a fixed text through the active provider, which can be a cloud provider.
- The messaging gateway (`gateway.service.ts`, `withTranscript()`) sends the audio of inbound voice notes to the active speech-to-text provider.

## Notes

- The consent answer is keyed by the question text. The text names every cloud
  provider, so an answer for one provider set does not cover another.
- No code move was needed. `command-center` already imports `chat`, and `chat`
  does not import `command-center`.
