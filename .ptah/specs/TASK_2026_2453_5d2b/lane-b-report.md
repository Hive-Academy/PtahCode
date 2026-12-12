# Lane B — Command Center reply source

## Behavior

A successful armed turn resolves the final newly committed assistant reply by tab, session and local message ID. Only the ID is added to the terminal pulse. The controller delivers the ordered root text once with the original token. Missing or stale lookups use the existing recap or empty string. Caption-only behavior and the existing sequence, token and success guards remain intact. Lane B made no backend, persona or voice implementation edits.

## Files changed

- `libs/frontend/chat-streaming/src/lib/message-finalization.service.ts`
- `libs/frontend/chat-streaming/src/lib/turn-state-applier.service.ts`
- `libs/frontend/chat-state/src/lib/tab-manager.service.ts`
- `libs/frontend/command-center/src/lib/components/command-center-page.controller.ts`
- `libs/frontend/chat-streaming/src/lib/message-finalization.service.spec.ts`
- `libs/frontend/chat-streaming/src/lib/turn-state-applier.service.spec.ts`
- `libs/frontend/chat-state/src/lib/tab-manager.last-terminal-pulse.spec.ts`
- `libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts`
- `libs/frontend/command-center/src/lib/components/command-center-spoken-source.ts`
- `libs/frontend/command-center/src/lib/components/command-center-spoken-source.spec.ts`

## Decisions

- Inspect the root text node or direct text children of a message. The execution tree builder places assistant blocks there. The copy helper descends into private subtrees, so it cannot provide this boundary.
- Scan newly committed roots backwards, ignoring blank text, reused IDs, and trailing tools. A stats-only fold returns null. Preserve formatting within each block and join with blank lines.
- Keep finalization before state changes for all tabs. Suppress IDs on aborted, interrupted and failed events. Keep the existing three-argument call for nonterminal events.
- Read the tab across workspaces without tracking tab changes in the effect. Never look up the latest message. The parser remains in lane A.
- Updated three controller test stubs to target lane A’s enqueueSpoken method. Prettier also reformatted existing lines in the listed files.

## Checks

Ran serially in this worktree. The five focused suites passed all 164 tests. The bilingual regression includes a 280-character recap, a newer unrelated reply and duplicate delivery. Other tests cover foreign IDs, session rebinds, failure, private subtrees, stats folds and fan-out.

- PASS 96 tests — `npx jest --config libs/frontend/chat-streaming/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-streaming/src/lib/message-finalization.service.spec.ts libs/frontend/chat-streaming/src/lib/turn-state-applier.service.spec.ts`
- PASS 1 test — `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/tab-manager.last-terminal-pulse.spec.ts`
- PASS 67 tests — `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/components/command-center-spoken-source.spec.ts`
- PASS  — `npx tsc --noEmit --project libs/frontend/chat-streaming/tsconfig.lib.json`
- FAIL 160 TypeScript errors — `npx tsc --noEmit --project libs/frontend/chat-streaming/tsconfig.spec.json`
- PASS  — `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json`
- FAIL 29 TypeScript errors — `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.spec.json`
- PASS  — `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
- FAIL 25 TypeScript errors — `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json`
- PASS with one max-lines warning in tab-manager.service.ts — `npx eslint libs/frontend/chat-streaming/src/lib/message-finalization.service.ts libs/frontend/chat-streaming/src/lib/turn-state-applier.service.ts libs/frontend/chat-state/src/lib/tab-manager.service.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.ts libs/frontend/chat-streaming/src/lib/message-finalization.service.spec.ts libs/frontend/chat-streaming/src/lib/turn-state-applier.service.spec.ts libs/frontend/chat-state/src/lib/tab-manager.last-terminal-pulse.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/components/command-center-spoken-source.ts libs/frontend/command-center/src/lib/components/command-center-spoken-source.spec.ts`
- PASS  — `npx prettier --write libs/frontend/chat-streaming/src/lib/message-finalization.service.ts libs/frontend/chat-streaming/src/lib/turn-state-applier.service.ts libs/frontend/chat-state/src/lib/tab-manager.service.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.ts libs/frontend/chat-streaming/src/lib/message-finalization.service.spec.ts libs/frontend/chat-streaming/src/lib/turn-state-applier.service.spec.ts libs/frontend/chat-state/src/lib/tab-manager.last-terminal-pulse.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/components/command-center-spoken-source.ts libs/frontend/command-center/src/lib/components/command-center-spoken-source.spec.ts`

The first streaming Jest run exposed a missing workspace lookup in the test double. The new fixtures now use the existing active-tab mock. The rerun passed. Repeated spec checks after fixture fixes still fail on unrelated types. Streaming includes existing branded ID and mock errors in the two edited specs and other suites. State includes session-identity and history fixture errors. Command Center includes incomplete ResizeObserverEntry fixtures. The final state and Command Center spec checks report no errors in lane B files. All three library checks passed.

The scoped `ptah_get_diagnostics` request reported 197 compiler errors across its coverage, including the existing implicit callback parameter in the finalization spec. Counts above come from the individual required tsc commands. The dependency index remained in progress, so I used targeted Ptah searches to inspect callers.

## Outstanding

- The project spec checks remain red as described above. No broad checks, app launch, or audio playback run.
- Coordinator follow-up for `libs/frontend/chat/src/lib/services/chat-store/completion-handler.service.spec.ts:213`. Its typed finalizeCurrentMessage mock returns void and should return null after recording the call. This falls outside the allowed projects and the exception for optional parameters or pulse fields. Identified by source review, not checked with a fourth project run.


## Review round 1

The controller now resolves both speech and unspoken captions through the same tab, session and message ID lookup. Captions apply `replyExcerpt` to the resolved reply, preserving the authored spoken block and using the recap only when resolution fails. The existing guards and excerpt limit are unchanged.

The controller spec covers a 280-character written recap without the authored block, missing and unknown IDs, another tab, a changed session, duplicate delivery and failed or aborted turns with nonempty recaps. Only the controller and its spec changed in this round.

- PASS — `npx prettier --write libs/frontend/command-center/src/lib/components/command-center-page.controller.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts`
- PASS (65 tests) — `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts`
- PASS — `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
- FAIL (25 errors in other files) — `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json`
- PASS — `npx eslint libs/frontend/command-center/src/lib/components/command-center-page.controller.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts`

The spec type check still reports errors in component, integration and scene specs, transcript-noise.ts, shared types and worker-protocol. Neither changed file has a diagnostic. No app launch or live-region playback was performed.
