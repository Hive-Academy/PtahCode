# Batch C report — Pi `auth check` replacement

## Files changed

- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts`
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts`

## What was replaced

- Removed the `~/.pi/agent/auth.json` read and parse (no `fs/promises`, `os` or `path` imports remain).
- `ensureTokensFresh()` now runs Pi's documented `pi auth check --provider <id>` for every
  `PI_PROVIDER_CANDIDATES` id. The ids come from `PI_PROVIDER_ENV_KEYS`: anthropic, openai,
  deepseek, gemini, mistral, groq, xai and openrouter. The checks run in parallel through the
  existing `probeCliVersionDetailed` helper. Each check is bounded by
  `PI_AUTH_CHECK_TIMEOUT_MS` (8 s) and never throws.
- Each check maps its exit code to the private `PiAuthCheckResult`:
  - exit 0 is `ready`.
  - exit 1 is `not-ready`.
  - Anything else is `unknown`: exit 2 (`invalid`), any other code, a timeout or spawn failure
    (`null`), and an older Pi that lacks `auth check` or `--provider`.
- The result of `ensureTokensFresh()` follows these rules in order:
  1. Any `ready` returns `true`.
  2. Otherwise, any known provider API-key env var returns `true`.
  3. Otherwise, if every check is `unknown`, it returns `true` (optimistic) and writes a
     `logger?.debug` line. This is what an older Pi version gets: the auth state is
     unknown, so the adapter does not report the user as signed out.
  4. Otherwise (at least one `not-ready`, no `ready`, no env var), it returns `false`.
- The `--session` / `--mode rpc` resume logic is unchanged (out of scope).

## Spec rewrite

- The `cli-adapter.utils` mock now covers `probeCliVersionDetailed`. The `fs/promises` /
  `mockReadFile` mock is gone and the doc header is updated. Both `beforeEach` blocks default
  every check to unknown (`{ exitCode: null }`).
- `describe('ensureTokensFresh()')` now has 8 cases:
  - It calls `['auth','check','--provider',<id>]` for all 8 candidates, using the resolved path.
  - exit 0 for any provider returns `true`.
  - exit 1, nothing ready and no env var returns `false`.
  - exit 1 with an env var set returns `true`.
  - All checks unknown with an env var set returns `true`.
  - exits 2 and 127 and `null` all count as unknown and return `true`.
  - All checks unknown and no env var returns `true`, and `logger.debug` is called
    (`createMockLogger` from `@ptah-extension/shared/testing`).
  - When the binary path is unresolved, it falls back to the bare `pi`.
- The env keys are cleared and restored around each test.

## Verification

The worktree's `node_modules` is corrupted, so the focused checks could not run. Many files
are zero-filled or missing (dated 15:20 to 15:21). Examples:
- `node_modules/jest/bin/jest.js` is 324 NUL bytes.
- `jest-util/package.json` is invalid.
- `@nx/eslint-plugin/index.js` is missing.
- `@types/jest` and `@types/vscode` are truncated.

Results:
- jest (`npx jest`, and the main checkout's jest binary): **did not run**.
  - `npx jest` failed with a `SyntaxError` in `jest.js`.
  - The main checkout's jest binary loaded, then the suite failed with "Invalid package config
    ...worktree\node_modules\jest-util\package.json".
  - The spec has **not** been executed.
- `tsc --noEmit -p libs/backend/cli-agent-runtime/tsconfig.spec.json` (main checkout's tsc):
  exit 2, with 2 errors, both inside the corrupted `node_modules/@types/{jest,vscode}`. There
  were **no errors in the pi-cli files**. This is partial evidence only, because the jest types
  were partly unparseable.
- eslint (main checkout's binary): **did not run**. The config import of `@nx/eslint-plugin`
  failed.
- `ptah_get_diagnostics`, scoped to both files and tried twice: unavailable ("TypeScript check
  still running after 45s").

**Needed:** repair `node_modules` in this worktree, for example with `npm ci`. Then rerun the
jest, tsc and eslint commands from `.ptah/tmp/pi-*.log`, or let PR CI run them.

## Proposed Removals

- A provider that was signed in only through Pi's own auth store, with an id outside the 8
  guessed candidates and no matching env var, can no longer be detected. The old `auth.json`
  parse accepted any provider key. This cannot be checked without a live `pi` binary.
- `ensureTokensFresh()` is still a single `boolean`, because that interface is shared by all
  adapters. The `unknown` state therefore reaches only a debug log line, not the renderer's
  auth-status row. This is a possible follow-up task.
