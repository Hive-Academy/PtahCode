# Speech grant redesign — Part A report

## Changes by file

- `libs/frontend/live-voice/src/index.ts`: exports the shared speech send API.
- `libs/frontend/live-voice/src/lib/engine/speech-send.ts`: defines scopes, grants, request builders, synchronous grant checks at RPC dispatch, provider pinning, and a three-attempt provider-change loop.
- `libs/frontend/live-voice/src/lib/engine/speech-send.spec.ts`: tests synchronous dispatch, expired grants, scope intersection, and provider-change retries, including expiry after a host refusal.
- `libs/frontend/live-voice/src/lib/engine/speech-dispatch-guard.spec.ts`: scans chat, Command Center, and live-voice source for speech RPC names outside the shared helper and the settings preview.
- `libs/frontend/live-voice/src/lib/engine/transcribe-approved.ts`: removed in favor of `sendSpeech`. There was no tracked matching spec in this worktree.
- `libs/frontend/live-voice/src/lib/engine/voice-surface.port.ts`: requires scope-aware capture, clip, and synthesis hooks; exports grant and consent types.
- `libs/frontend/live-voice/src/lib/engine/tts-playback-queue.ts`: gives the synthesizer a scope that expires when its sentence is removed.
- `libs/frontend/live-voice/src/lib/engine/tts-playback-queue.spec.ts`: checks the new scope callback shape.
- `libs/frontend/live-voice/src/lib/engine/voice-session-loop.ts`: routes transcription and synthesis through the shared helper; binds scopes to session exit, ownership, retained clip, capture epoch, and queue sentence; drops unsent clips with the required notice; detaches cancelled PTT starts so later presses start afresh, and uses a monotonic press ID even when two presses have the same timestamp.
- `libs/frontend/live-voice/src/lib/engine/voice-session-loop.spec.ts`: updates existing coverage for grant dispatch and adds expired-question, refusal, and deferred PTT press/release cases. No tests were skipped.
- `libs/frontend/live-voice/src/lib/state/voice-privacy.ts`: clarifies that spoken text can come from the written reply, so the question accurately covers the provider pair. Reviewed and retained.
- `libs/frontend/chat-state/src/lib/confirmation-dialog.service.ts`: accepts an optional abort signal and cancels only the dialog opened with that signal.
- `libs/frontend/chat-state/src/lib/confirmation-dialog.service.spec.ts`: tests aborting an open dialog and aborting an older caller without closing a newer dialog.
- `libs/frontend/chat/src/lib/services/chat-voice/cloud-speech-consent.service.ts`: returns scope-bound grants or cancellation, asks only for cloud providers, keeps acceptance keyed by question text, and closes a shared question when all waiting scopes expire.
- `libs/frontend/chat/src/lib/services/chat-voice/cloud-speech-consent.service.spec.ts`: covers local grants, provider-set changes, shared questions, cancellation, and scope-bound grant expiry.
- `.ptah/specs/TASK_2026_2598_29ec/voice-consent-flow-analysis.md`: appended a short Resolved section.

## Design choices

The consent service polls waiting scopes every **150 ms**, only while a question is open, and clears the interval when the question settles. A question stays open while at least one caller remains valid. Dialog abort uses its resolver identity, so an old caller cannot close a replacement dialog. Stored acceptance is added only after Continue while a caller is still valid.

A transcription scope requires the same exit epoch, active loop, retained clip at its slot, and surface ownership. A synthesis scope adds loop activity, unchanged exit epoch, and ownership to the queue sentence scope. Capture start uses its capture epoch and ownership. The loop also intersects grants returned by a surface with its own scope before dispatch. A monotonic PTT press ID prevents a stale start from clearing a later press, even when both presses have the same clock timestamp.

## Verification

- `npx jest --config libs/frontend/live-voice/jest.config.ts --runInBand --coverage=false --runTestsByPath` for `voice-session-loop.spec.ts`, `speech-send.spec.ts`, `tts-playback-queue.spec.ts`, `voice-privacy.spec.ts`, and `speech-dispatch-guard.spec.ts`: **pass, 228 tests**. The guard passed with the current concurrent Part B edits.
- Same focused Jest command with `libs/frontend/chat-state/jest.config.ts` and `confirmation-dialog.service.spec.ts`: **pass, 10 tests**.
- Same focused Jest command with `libs/frontend/chat/jest.config.ts` and `cloud-speech-consent.service.spec.ts`: **pass, 14 tests**.
- `npx tsc --noEmit --project libs/frontend/live-voice/tsconfig.lib.json`: **pass**.
- `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json`: **pass**.
- `npx tsc --noEmit --project libs/frontend/live-voice/tsconfig.spec.json`: **fails** on existing ES target errors in `transcript-noise.ts` and shared BigInt files. With `--target es2020`, **passes**.
- `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.spec.json`: **fails** on existing type errors in `session-identity.spec.ts`, `tab-manager.*.spec.ts`, and `tab-restore-sanitize.spec.ts`, plus shared BigInt target errors. With `--target es2020`, the unrelated chat-state spec errors remain. None is in this Part A write set.
- `npx eslint` on the 13 changed TypeScript files and an additional pass on the reviewed privacy file: **0 errors, 12 warnings** (11 existing non-null assertions in the large loop spec and one max-lines warning in the loop).
- `npx prettier --write` on the 13 changed TypeScript files: **pass**.

## Remaining

Part B owns the chat and Command Center surfaces and their tests. The strict chat-state spec TypeScript project remains blocked by existing errors outside this write set. The strict live-voice spec TypeScript project needs the existing ES target configuration fixed outside this write set; the changed specs compile with the ES2020 override.

## Skills

`angular-frontend-patterns` and `ui-ux-designer` are available in the workspace. The Angular patterns skill was read for the service review. No UI or template was changed, so the UI design skill was not needed. No required skill is missing.
