# Status report to the parent session

The `ptah_agent_report` call was refused (`unattributed-caller`: this session's
child identity could not be verified), so per CLAUDE.md the report is written
here instead.

## Codex bundling task — PR open

**PR: https://github.com/Hive-Academy/PtahCode/pull/1736** (head `818bc71e4c`,
branch `fix/drop-bundled-codex-package`). CI is being watched; result not in yet.

### Findings

- `@openai/codex-sdk` is **dead**: nothing imports it. Two existing guards
  already forbid importing it (`codex-lane-parity.spec.ts`,
  `codex-native-binary-path.spec.ts`) because Codex runs over the app-server
  protocol against the native binary. Its only non-comment references were two
  dependency entries, two esbuild `external` lists, and a postinstall
  `windowsHide` patch of code that never runs.
- It worked purely as a **transitive vehicle**: `@openai/codex-sdk` →
  exact-pinned `@openai/codex` → six `@openai/codex-<platform>`
  optionalDependencies carrying the native binaries. Declaring the SDK in the
  Electron manifest was the only reason the binaries entered the packaged app.
- The **bundled Codex CLI is not dead** — this is where the user's premise does
  not hold. `select-codex-executable.ts` is installed-first with the bundle as
  fallback: it backs the `CODEX_MIN_SUPPORTED_VERSION = 0.165.0` floor, the
  mid-session `activateFallback` method-gap recovery, and a user-visible
  `source === 'bundled'` state in the onboarding provider panel.
- The premise is also wrong for Claude: `@anthropic-ai/claude-agent-sdk` is a
  bundled npm package and *is* the Claude engine. `@github/copilot` is bundled
  the same way Codex is. Codex is unusual only in size (~515 MB unpacked per
  platform).

### What the PR does

Removes the SDK and declares `@openai/codex` directly in
`apps/ptah-electron/package.json`, so the bundle ships with one hop fewer and an
explicit dependency. 14 files: root `package.json` + lock, Electron and
mcp-bench `project.json` externals, `electron-builder.yml` comment, a new
`packaged-deps.spec.ts` guard, the windows-hide patch + spec,
`.github/dependabot.yml`, three comment fixes, and this spec folder.
`asarUnpack` globs and per-platform `files` exclusions untouched.

### Verification

`packaged-deps.spec.ts` 15 passed; `patch-windows-hide-deps.spec.ts` 17 passed;
eslint 0 errors. No build/package/e2e (CLAUDE.md), so **nothing locally or in CI
asserts the packed installer still contains the Codex binaries** — true before
this change too. Local `typecheck` for ptah-electron/mcp-bench OOMs at the
default 2 GB heap (pre-existing, recorded in
`.ptah/specs/TASK_2026_2285_a3d1/context.md`); passes at 6144 MB; CI runs it.
Logic review: no blocking defects. Style review: 2 Major + 5 Minor, all
addressed before the commit.

### PR #1724

Touches `package.json` and `package-lock.json` only (0.171.0 → 0.174.0, all
eight packages) and **conflicts with this branch on both**. After #1736 merges
it needs a rebase or `@dependabot recreate`; the recreated PR will cover
`@openai/codex` plus the six platform packages, without the SDK. Not touched
from here, as instructed.

### Open question for the user (NOT answered)

Whether to also drop the ~515 MB bundled Codex. #1736 **keeps** it. Dropping it
is mechanically small (remove `@openai/codex` from the Electron manifest, the
asarUnpack globs and the `files` exclusions) and degrades cleanly to
`CodexExecutableUnavailableError` with an install hint, but it costs: no
out-of-the-box Codex, a hard error instead of a silent fallback for users below
0.165.0, and `activateFallback` becomes unreachable. That is a product decision.

Also worth flagging: a packed-output check for the Codex binaries (analogous to
`verify-packed-native.js`) does not exist — the logic reviewer rated that a
moderate residual risk, and it is out of scope here.
