# G9c · TASK_2026_2443_4054 · GitHub #1732

Implemented the G9c write set with the D-54 extension. The Antigravity matrix row keeps CLI sign-in as its default. Run payer opens a popover offering Antigravity · CLI sign-in and Gemini API · API key. Each choice copies only the explicit cli and nativeConnectionId fields for one spawn. A clipboard failure shows those same arguments for manual copying. No launch, saved selection, credential lookup or migration occurs in this UI.

Live and restored agy cards use the host binding. Sparse updates to the same agent can retain its known binding. Missing or invalid evidence displays “Payer unavailable · No verified connection”. Other CLIs retain their existing account presentation. ExecutionHeader accepts an optional run for CLI callers. Its current subagent caller needs no binding.

## Changed files

- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts` — Explicit spawn choices and CLI sign-in default.
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts` — Choice, rendered popover, clipboard failure and payer label tests.
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.ts` — Run payer popover and copy status.
- `libs/frontend/chat/src/lib/components/molecules/execution-header/execution-header.component.ts` — Shared run label and conditional CLI display.
- `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts` — Visible bound payer or reason on the agent card.
- `libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts` — Validated binding on fresh, replacement, reopened, exited and restored agents.
- `libs/frontend/chat-streaming/src/lib/agent-monitor.store.spec.ts` — Live, sparse exit, history, absent and invalid ID coverage.

## Focused verification

- `npx jest --config libs/frontend/chat-streaming/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-streaming/src/lib/agent-monitor.store.spec.ts` — Exit 0, 1 suite, 231/231 passed, 0 snapshots. Existing permission replay logging appeared.
- `npx tsc --noEmit --project libs/frontend/chat-streaming/tsconfig.lib.json` — Exit 0, no diagnostics.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts` — Exit 0, 1 suite, 57/57 passed, 0 snapshots. The earlier run before adding the popover test passed 56/56.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts libs/frontend/chat/src/lib/components/molecules/execution-header/execution-header.component.spec.ts libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts` — Exit 0, 5 suites, 165/165 passed including the 57 matrix cases, 0 snapshots.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Exit 0, no diagnostics on both runs.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` — Exit 2, final 395 errors matching the supplied baseline, zero in G9c files. The first run had 397 with two TS2345 errors in concurrent G8f providers-settings.component.spec.ts. Both cleared on rerun.
- `npx eslint libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.ts libs/frontend/chat/src/lib/components/molecules/execution-header/execution-header.component.ts libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts libs/frontend/chat-streaming/src/lib/agent-monitor.store.spec.ts` — Exit 0, 0 errors and 10 warnings (7 non-null assertions, 2 file lengths, 1 template complexity). The first pass had 11 warnings. Removed the new non-null assertion.

Neither sentinel appeared in captured Jest output. The tests check rejected data in the monitor, header text and rendered clipboard failure status.

## Coordinator follow-up

No open G9c contract decisions. Template typecheck and Electron visual review remain with the coordinator per the brief. Check Run payer at wide and collapsed table widths, focus restoration, and the agent card line for both bindings and missing history. All three requested skills were available. No commit, push, Nx or verify wrapper.
