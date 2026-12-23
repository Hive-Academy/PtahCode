# Speech consent redesign, Part B

## Implementation

| File                                    | Change                                                                                                                                                                                                                                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| chat-voice-registry.service.ts          | Bound turn-on consent to the request counter, capture to the selected session and claim, and clip and synthesis grants to app-wide ownership. A cancelled clip from an ended session reports lost words to the mounted composer or remembers the notice for its next mount. |
| chat-voice-registry.service.spec.ts     | Exercised a real open dialog across voice exit, draft handback, the composer notice and a late Continue. Added a provider-pair change followed by refusal.                                                                                                                  |
| chat-voice.testing.ts                   | Required an expected provider for synthesis in the fake host as well as transcription.                                                                                                                                                                                      |
| voice-input.service.ts                  | Passed the consent callback and transcription request to sendSpeech. Mapped declined, unknown and cancelled outcomes to recording errors.                                                                                                                                   |
| voice-input.service.spec.ts             | Migrated grants and provider-change retries and verified each refusal message and zero uploads.                                                                                                                                                                             |
| composer-voice-button.component.ts      | Scoped recording start and upload to component lifetime, visibility, tab and operation. Start also checks live voice ownership. Emission of a successful transcript requires the upload scope to remain valid.                                                              |
| composer-voice-button.component.spec.ts | Migrated recorder doubles to scoped grants and the shared dispatch helper. Used the real consent service and dialog to test hidden, switched and late-Continue cases.                                                                                                       |
| command-center-voice.service.ts         | Captured the generation separately at each consent request. Capture checks it after the answer and before claiming voice.                                                                                                                                                   |
| command-center-voice.service.spec.ts    | Migrated the cross-surface consent call and tested a pending cloud upload when another surface takes ownership. Checked dialog closure, zero sends, draft preservation and the dropped-recording notice.                                                                    |
| command-center-page.component.ts        | Reviewed the existing key/orb arbitration, corrected the key field comment and named hold cancellation for both sources. Blur, hidden document, focus leaving the page and destruction cancel a held input. An ignored key press cannot claim the release.                  |
| command-center-page.component.spec.ts   | Added two complete consecutive keyboard holds to the existing overlap and focus-loss coverage.                                                                                                                                                                              |
| command-center-page.controller.spec.ts  | Updated the two direct capture-hook calls to pass a SpeechScope under the expanded write set.                                                                                                                                                                               |
| failure-and-fallback.spec.ts            | Claimed the surface through the capture hook before simulating an active loop.                                                                                                                                                                                              |
| voice-turn-loop.spec.ts                 | Established scoped ownership for simulated active captures.                                                                                                                                                                                                                 |
| delegation-and-status.spec.ts           | Established scoped ownership for the simulated active capture.                                                                                                                                                                                                              |
| voice-consent-flow-analysis.md          | Added Part B outcomes to the resolution history.                                                                                                                                                                                                                            |

## Scope choices

Both direct button hosts, lane-composer and subagent-lane-composer, inherit their injector. Neither provides SESSION_CONTEXT itself. The session embed provides a tab ID signal and SESSION_VISIBLE for embedded chat. The button snapshots the scoped ID and requires it to still match the context and TabManagerService.activeTabId. Agent-continue-input can also host lane-composer from a canvas lane, and Command Center can render subagent-lane directly alongside its session embed. For either direct host without an inherited tab context the tab is treated as active. An inherited visibility signal still applies.

A stop can be invalidated by destruction, tab or visibility change, or a superseding operation. VoiceInputService receives only the cancellation reason, so it uses the neutral composer message. Live voice taking over the microphone triggers a stop and allows an otherwise valid upload.

Chat has no app-wide owner token before its first capture. The pre-claim check therefore requires the selected registry session and checks the token if already held. After the claim, dispatch requires actual token ownership. During verification the shared loop initially required ownership before calling the claim hook, preventing first capture. This was reported upstream. The shared loop now checks the capture epoch before the hook and ownership after it. The coordinator added regression coverage for this ordering in voice-session-loop.spec.ts. Part B made no edits in live-voice.

## Verification

- Focused chat Jest passed 75 tests across the registry, voice input and composer button specs.
- Focused Command Center Jest passed 235 tests across the voice service, page component, page controller and three integration specs listed above.
- Each Jest run used the project's Jest config, --runInBand, --coverage=false and --runTestsByPath.
- The chat, Command Center and live-voice library TypeScript projects each passed with --noEmit.
- The same three spec TypeScript projects each exited 2. No diagnostic named a Part B file. Scoped Ptah compiler diagnostics also found no errors in the requested files.
- ESLint passed on the 15 changed TypeScript files with zero errors and three warnings. Prettier formatted the changed files.
- Initial focused surface runs exposed the first-capture defect. The passing counts above are from reruns with the corrected shared hook.
- The workspace has both angular-frontend-patterns and ui-ux-designer. The Angular skill was used for lifecycle and signal handling. No template or visual design changed.
- Focused host regression Jest passed 202 tests across chat-input.component, chat-input.command-center-lock, lane-composer.component and subagent-lane.component.
- The live-voice speech-dispatch-guard spec passed before and after the migration. The final focused runs passed **513 tests in 14 suites**, with zero failures or skips.

## Remaining

The spec TypeScript projects retain baseline errors outside the changed files. The requested surface behavior and focused verification are complete.
