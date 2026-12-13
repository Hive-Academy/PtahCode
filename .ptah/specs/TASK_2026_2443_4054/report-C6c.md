# C6c · TASK_2026_2443_4054 · GitHub #1732

## Delivered

- `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts`
- `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts`

Added the Codex pair after Gemini, API first by default. Active cards lead their pair. Unconfigured cards remain excluded from pickers.

The pure TypeScript model uses CONNECTION_DISPLAY_NAMES for both card names. It receives a CodexHomeSnapshot, NativeApiKeyStatus and display labels grouped by payer. No draft or secret is required. Tests cover the `9 matrix, stale and forged commands, masked hints, sentinel exclusion, the affected consumers, and partial storage outcomes.

## Drawer handoff

- Call codexConnectionConfirmation(action, context). Null means unavailable. A null prompt allows a direct action. Otherwise show the prompt and retain the command until confirmation. Cancel discards it without dispatch.
- Use save for save or replace. It automatically selects store-only on unknown. The separate save-only choice exists only on ChatGPT. Re-read before retrying activate. Use login for ChatGPT, delete for removal, consent for E and stop for revocation.
- Call confirmedCodexCommand with the original action, fresh context and pending command before dispatch. Null requires reselection. Strip the local action discriminator when constructing the strict RPC parameters. The caller supplies the slot and draft only where the RPC requires them. The host remains authoritative.
- CODEX_ACTIVATING and codexCommandMessage provide progress and outcome copy. Null leaves feedback to the caller. Omit the B key retention line when storage is unreadable or disabled to avoid claiming a key exists or is absent.

## Focused checks

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts` exited 0. Both suites passed, 24 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` exited 2. No diagnostics in the four changed files.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` exited 2. No diagnostics in the four changed files.
- `npx eslint libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts` exited 0 with no errors or warnings after removing spec non-null assertions.

## Coordinator notes

Both chat type checks remain red outside the write set. No out-of-scope edits or pending contract decisions. All three skills were available. This batch has no Angular template or RPC wiring. No live account or credential was used. No commit or push.
