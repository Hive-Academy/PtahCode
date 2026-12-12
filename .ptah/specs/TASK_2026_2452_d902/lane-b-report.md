# Lane B renderer

## Files changed

- `libs/frontend/chat-types/src/lib/chat-types.ts` — Add optional Hands-on and provider warning fields.
- `libs/frontend/chat-state/src/lib/tab-persistence.ts` — Exclude enforcement feedback from storage and validate the restored override.
- `libs/frontend/chat-state/src/lib/tab-manager.service.ts` — Add two tab setters.
- `libs/frontend/chat-state/src/lib/command-center-persona.ts` — Select the role and append delegation rules while leaving the spoken persona intact.
- `libs/frontend/chat-state/src/index.ts` — Expose the role helper and rules.
- `libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts` — Check override persistence and hint removal.
- `libs/frontend/chat-state/src/lib/command-center-persona.spec.ts` — Cover origin validity, override, instructions and byte limit.
- `libs/frontend/chat/src/lib/services/message-sender.service.ts` — Send the role and process enforcement on start, continue and queued sends. Apply queued status context.
- `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts` — Send role on activating resume and handle enforcement feedback.
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts` — Pass the originating role on both rewind calls.
- `libs/frontend/core/src/lib/services/claude-rpc.service.ts` — Forward the optional role through the rewind RPC wrapper.
- `libs/frontend/chat/src/lib/components/templates/chat-view.rewind-persona.spec.ts` — Verify both rewind calls and actual RPC field omission.
- `libs/frontend/chat/src/lib/services/chat-store/session-loader.command-center-persona.spec.ts` — Check activation, Hands-on and passive omission, and all three enforcement outcomes.
- `libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts` — Test all sender paths, warning feedback and status context.
- `libs/frontend/command-center/src/lib/components/command-center-header.component.ts` — Add the pressed button and inline warning.
- `libs/frontend/command-center/src/lib/components/command-center-page.component.ts` — Bind controls to the marked root and guard running turns.
- `libs/frontend/command-center/src/lib/components/command-center-page.component.html` — Wire header inputs and change output.
- `libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts` — Test accessible toggle state, disabled state and conditional warning.
- `libs/frontend/command-center/src/lib/integration/integration-harness.testing.ts` — Support real sender integration and reactive tab updates.
- `libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts` — Compare voice and typed start RPCs, toggle twice and check running state.
- `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` — Provide the streaming check in the page test harness.

## Template changes

- Inline header template adds a Hands-on button using ptahButton, aria-pressed, a visible On/Off badge and an explanatory title. A non-blocking status paragraph appears below the controls when delegation is prompt-only.
- Page HTML supplies the marked tab’s override, warning and disabled state and handles the change event.

## Decisions

- Use one activation predicate for activate, persona and role. A targeted history restore omits activate even if the caller supplied it, so the same guard keeps the role off passive requests.

- Persist only an explicit true override for a valid origin on restore. Provider capability belongs to the live session and can change, so it is discarded on save and restore. Both are reversible tab fields.
- Use the marked root because coordinator.send targets it even when a child is visible. Disable the switch until a root is selected and while starting, running, resuming, switching or streaming. A change writes only tab state.
- Keep the base persona in Hands-on mode. Send the role independently and omit its key when undefined. The renderer rewind wrapper needed an optional trailing argument for both preview and commit.
- Reuse the existing status helper for queued sends. Its optional private context type matches ordinary sends. No context leaves the prompt unchanged.
- Verified the voice loop passes the draft source to submitDraft, which drops source before sendCommand and coordinator.send. The integration test starts at submitDraft and compares actual chat:start requests through MessageSenderService.

## Verification

- Passed 10 tests with `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/command-center-persona.spec.ts libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts`
- Passed 23 tests with `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts libs/frontend/chat/src/lib/components/templates/chat-view.rewind-persona.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.command-center-persona.spec.ts`
- Passed 83 tests with `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`

Initial Command Center failures involved mock dependencies and selectors expecting the first title or badge. The final passing runs include the page suite. Chat gained a runtime rewind check after the first 17-test pass.

- `npx eslint libs/frontend/chat-types/src/lib/chat-types.ts libs/frontend/chat-state/src/lib/tab-persistence.ts libs/frontend/chat-state/src/lib/tab-manager.service.ts libs/frontend/chat-state/src/lib/command-center-persona.ts libs/frontend/chat-state/src/index.ts libs/frontend/chat-state/src/lib/tab-restore-command-center.spec.ts libs/frontend/chat-state/src/lib/command-center-persona.spec.ts libs/frontend/chat/src/lib/services/message-sender.service.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts libs/frontend/chat/src/lib/components/templates/chat-view.component.ts libs/frontend/core/src/lib/services/claude-rpc.service.ts libs/frontend/chat/src/lib/components/templates/chat-view.rewind-persona.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.command-center-persona.spec.ts libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts libs/frontend/command-center/src/lib/components/command-center-header.component.ts libs/frontend/command-center/src/lib/components/command-center-page.component.ts libs/frontend/command-center/src/lib/components/command-center-page.component.html libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts libs/frontend/command-center/src/lib/integration/integration-harness.testing.ts libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` exited 0 with five existing warnings (four long files and an empty createNewSession). The module boundary rule skipped because the project graph was unavailable. The first run also flagged a non-null assertion that I removed.
- ptah_get_diagnostics on all 21 changed files initially caught the queued context type and a narrow mock RPC signature. Both are fixed. Final compiler output reported 530 errors overall. Only three were attributed to requested files, all TS2352 in unchanged ResizeObserverEntry fixtures at command-center-page.component.spec.ts lines 951, 994 and 1012. I left those unrelated fixtures alone.

- After the coordinator update, reran the above chat tests (23 passed, 116 total across the focused suites). `npx eslint libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.command-center-persona.spec.ts` passed with the existing file length and empty method warnings. Module boundary checking was skipped again.

- Follow-up ptah_get_diagnostics found no diagnostics in either changed resume file. It listed 392 errors in sibling files.

## Remaining verification

- Coordinator owns Angular template checking. No browser was connected and no serve, build or e2e target was started. Angular component tests exercised the DOM. Electron layout and live provider enforcement remain unverified.
- The shared resume contract now declares the role and feedback. SessionRewindParams now also declares sessionRole, verified in rpc-session.types.ts. The renderer sends it and tests cover that boundary. The coordinator was notified via ptah_agent_report to coordinate shared and backend support. No backend or shared files were edited here.
- Both assigned skills were found and read from repository SKILL.md files.
