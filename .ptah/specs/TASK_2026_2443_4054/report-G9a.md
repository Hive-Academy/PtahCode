# G9a · TASK_2026_2443_4054 · #1732

Implemented F5 in the G9a write set including the D-50 extension. No commit or push.

## Changes

- `libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts` — Uses the exact id for §7 picker labels, keeps blocked and missing native drivers visible, and separates eligibility from display. The interim codexSignInLabels fallback remains for C6a.
- `libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts` — New tests for four independent ids, stale metadata, sentinel exclusion, missing rows and blocked credentials.
- `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.ts` — Checks the current options again before activation, explains deferred Gemini key checks, and keeps the exact provider for defaults and model loading.
- `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts` — Exercises all three save scopes, model and effort, route reload and inheritance, eligibility loss and failed activation with no follow-up write.
- `libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.ts` — Shows the §7 route and default chooser by exact id, including recovery for a blocked native driver.
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts` — Prevents Gemini API from reading CLI sign-in as its own external auth. Checks Gemini API eligibility again at activation. Native activation uses thirdParty with the selected provider id and scope. No key is added to the activation patch.
- `libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts` — D-50 updates the interim Codex expectations and covers all four restored native routes with no connection row.

## Final focused checks

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts` — Exit 0. 3 suites passed, 113 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` — Exit 2, 395 errors matching the supplied baseline. The only diagnostic in the write set is the existing TS2741 at main-agent-reassign-popover.component.spec.ts(1578,7), AMBIENT_CONNECTED lacks transportTimeout.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — Exit 0, no diagnostics.
- `npx eslint libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.ts libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.ts libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts` — Exit 0. 0 errors, 2 existing max-lines warnings in main-agent-reassign-popover.component.ts (860) and providers-connection-setup.service.ts (979).

The first focused run passed 112 tests before adding the reload case. Its type-check results were the same. A new non-null assertion warning was removed. Ptah diagnostics on the seven files reported 498 errors including siblings and only the existing ambient fixture error in requested files. The brief specifies core lib only, so core spec was not run.

## Coordinator handoff

- No outstanding G9a decision. D-50 is implemented. C6a still owns removing the legacy fallback. G9d owns chat-view and message-sender.
- Renderer tests simulate the route reread, override clear and failed provider activation through state stubs. They do not exercise disk persistence, live credentials or a real host. A failure of a later model or effort write after a successful provider activation retains the existing partial-save feedback contract.
- The coordinator owns template type checking and Electron visual review. Check the blocked driver and Change action, the deferred check notice, and scope reload against the host.
- Loaded angular-developer, angular-frontend-patterns and ui-ux-designer. Used the lane's focused checks only. No build, nx, verify or parallel-lane edits.
