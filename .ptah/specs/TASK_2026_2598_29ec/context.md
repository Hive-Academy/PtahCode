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

## Evidence

Each new test was run on the old code (it failed) and on the new code (it
passes). Logs are in `.ptah/tmp/` (not committed). Both themes were checked in
the Electron app for the chat dialog and the command center dialog.

## Other paths that send speech data to a cloud provider without a question

Not changed here. They need a decision.

- The voice preview in the settings (`local-tts-panel.component.ts`, `previewVoice()`) sends a fixed text through the active provider, which can be a cloud provider.
- The messaging gateway (`gateway.service.ts`, `withTranscript()`) sends the audio of inbound voice notes to the active speech-to-text provider.

## Notes

- The consent answer is keyed by the question text. The text names every cloud
  provider, so an answer for one provider set does not cover another.
- No code move was needed. `command-center` already imports `chat`, and `chat`
  does not import `command-center`.
