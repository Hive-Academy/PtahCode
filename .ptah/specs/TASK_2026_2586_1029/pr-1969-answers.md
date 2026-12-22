# Answers for the review threads of PR 1969 (draft; post only when the user agrees)

Finding c (cli-engine and `LaneRoutingUserPinRecording`): by design, known limit of 2.1.5.
Evidence: commit `e77c38d3ad` ("honor only lane pins that the user named"). Its notes state that Electron registers the
activation marker (`phase-2-libraries.ts`, `expected-resolvable.ts`) and that other hosts do not. The CLI engine host
keeps the earlier behavior: gate pins are accepted without a proof that the user named the lane. Electron, the release
channel, verifies pins. Follow-up: record pins in the CLI submit path, then register the marker.

Finding d (`queuedInputCount`): fixed in PR 1984 (`CodexChatAdapter` and `ProviderSessionChatAdapter` now implement it;
tests in new `*.queued-input.spec.ts` files and `codex-chat-peer-queue.spec.ts`).

Finding e (hoverable title tooltip): not a regression; native `title` tooltips are not hoverable either and the code
comment says "like a native tooltip". Follow-up task for a hoverable tooltip with a pointer grace area. No change in 2.1.5.

Findings a and b (`publish-electron.yml`): fixed in PR 1984.
