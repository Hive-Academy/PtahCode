# Drop the bundled `@openai/codex-sdk` dependency

Branch `fix/drop-bundled-codex-package`, worktree
`.claude-worktrees/fix-drop-bundled-codex-package-62715a5e5966`.

## The question

Dependabot PR #1724 bumps the `codex` group (`@openai/codex`,
`@openai/codex-sdk` and six `@openai/codex-<platform>` binary packages). The
user asked whether Ptah needs to ship a Codex npm package at all, given that
other providers are resolved as system-installed CLIs.

## What the code actually does

### `@openai/codex-sdk` — dead

Nothing imports it. The only non-comment references were:

- `package.json` (root) and `apps/ptah-electron/package.json` dependency entries
- `external` lists in `apps/ptah-electron/project.json` and
  `tools/mcp-bench/project.json` (esbuild externals for a package never imported,
  so a no-op)
- the postinstall `windowsHide` patch in
  `scripts/windows-hide-patch/patch-windows-hide-deps.js`, which rewrote the
  `child_process` import of `dist/index.js` for `codex exec` spawns that no
  longer happen

Two existing guards already forbid importing it, because Codex was migrated to
the app-server protocol over the native binary:

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-lane-parity.spec.ts`
  — "has no Codex SDK import in the native adapter or host lane compositions"
- `libs/backend/agent-sdk/src/lib/detector/codex-native-binary-path.spec.ts`
  — `expect(source).not.toContain('@openai/codex-sdk')`

### `@openai/codex` + `@openai/codex-<platform>` — live, by design

`@openai/codex` is never imported either, but it is resolved at runtime:
`resolveCodexNativeBinaryPath`
(`libs/backend/agent-sdk/src/lib/detector/codex-native-binary-path.ts`) calls
`require.resolve('@openai/codex/package.json')` and probes
`vendor/<triple>/bin/codex[.exe]` inside the matching
`@openai/codex-<platform>` package (an `optionalDependencies` entry of
`@openai/codex`). `@openai/codex-sdk` depends on `@openai/codex` at an exact
version, so declaring the SDK in the Electron manifest was the _only_ reason
the CLI and its native binaries entered the packaged app.

Selection policy — `libs/backend/codex-runtime/src/lib/select-codex-executable.ts`:

- **installed first.** `installedCandidates()` (PATH / `which codex`, npm global
  roots) is probed before the bundle. An installed Codex >= `0.165.0` always wins.
- **bundled as fallback,** used when no installed Codex is found, when the
  installed one is below `CODEX_MIN_SUPPORTED_VERSION = 0.165.0`, or when the
  installed one lacks an app-server method the runtime needs
  (`markUnsupported` / `activateFallback`, surfaced as "The next session will
  use bundled Codex").
- the bundle is user-visible: `libs/frontend/onboarding/.../provider-panel.component.ts`
  renders a `source === 'bundled'` state ("Ptah's bundled copy is used") and
  suppresses the install dialog that other providers get.
- `.github/dependabot.yml` is configured to track the bundle weekly, which is
  why PR #1724 exists.

## Decision

Two commits, deliberately separable.

1. **Remove `@openai/codex-sdk`** (commit 1). Dead weight: unused JS, a
   postinstall patch of code that never runs, and dependabot churn. `@openai/codex`
   was declared directly in `apps/ptah-electron/package.json` so the bundle kept
   shipping while the dead SDK went away.
2. **Drop the bundled Codex entirely** (commit 2). The user asked for this after
   reading the trade-off below: Codex is now resolved from the user's installed
   CLI, like every other CLI provider.

The user's premise that other providers ship nothing does not hold for Claude:
`@anthropic-ai/claude-agent-sdk` is a bundled npm package and _is_ the Claude
engine. Copilot ships `@github/copilot` the same way Codex does (see the
`asarUnpack` comment). Codex is unusual only in size.

## Cost of the bundle (the basis for decision 2)

`node_modules/@openai/codex-win32-x64` is ~515 MB unpacked:

| file                                                         | size     |
| ------------------------------------------------------------ | -------- |
| `vendor/x86_64-pc-windows-msvc/bin/codex.exe`                | 388.5 MB |
| `vendor/x86_64-pc-windows-msvc/bin/codex-code-mode-host.exe` | 77.0 MB  |
| `vendor/.../codex-resources/codex-windows-sandbox-setup.exe` | 18.9 MB  |
| `vendor/.../codex-resources/codex-command-runner.exe`        | 8.5 MB   |

`electron-builder.yml` excludes the other platforms per target, so each
installer carries the binaries for its own platform only — still the largest
single item in the package. Dropping the bundle is mechanically small (remove
`@openai/codex` from the Electron manifest, remove the `asarUnpack` globs and
the per-platform `files` exclusions) and degrades cleanly: `bundledCandidate()`
returns `undefined`, `selectCodexExecutable` throws
`CodexExecutableUnavailableError` with an install hint, and the onboarding panel
shows Codex as a missing provider with its install dialog. It costs: Codex
stops working out of the box; users on an installed Codex < 0.165.0 get a hard
error instead of a silent fallback; `activateFallback` becomes unreachable.

## Changes

- `package.json`, `package-lock.json` — drop `@openai/codex-sdk`
- `apps/ptah-electron/package.json` — `@openai/codex-sdk` -> `@openai/codex`
- `apps/ptah-electron/project.json`, `tools/mcp-bench/project.json` — drop the
  esbuild externals entry
- `apps/ptah-electron/electron-builder.yml` — the `asarUnpack` comment now
  states why `@openai/codex` is declared and what unpacks because of it
- `scripts/windows-hide-patch/patch-windows-hide-deps.js` + spec — drop the
  `@openai/codex-sdk` patch; retarget the "any installed version" test to
  `@cursor/sdk`
- `apps/ptah-electron/src/config/packaged-deps.spec.ts` — new guard: the app
  manifest declares `@openai/codex` and no manifest declares
  `@openai/codex-sdk`
- `.github/dependabot.yml` — drop the `@openai/codex-sdk` entries
- comment corrections in `windows-hide-spawn.guard.spec.ts`,
  `ptah-windows-hide-child-process.cjs`, `scripts/agent-usage-report.ts`

## Commit 2 — dropping the bundle

### What it changes

- `apps/ptah-electron/package.json` — drop `@openai/codex`. This alone is what
  stops the binaries entering the installer.
- `apps/ptah-electron/electron-builder.yml` — drop the six `asarUnpack` globs
  (nothing to unpack) and the six per-platform `files` exclusions in the mac,
  win and linux blocks (nothing to exclude).
- root `package.json`, `libs/backend/agent-sdk/package.json`,
  `libs/backend/auth-providers/package.json`, `package-lock.json` — drop the
  dependency outright, so it is not installed for development or CI either
  (−123 lock lines, −~515 MB per `npm ci`).
- `libs/backend/auth-providers/eslint.config.mjs` — drop the now-pointless
  `@nx/dependency-checks` `ignoredDependencies: ['@openai/codex']`. Its comment
  was already stale: it described a `require.resolve('@openai/codex/package.json')`
  in `codex-account-usage.service.ts` that the service no longer does (it spawns
  the native binary through `resolveCodexNativeBinaryPath`).
- `scripts/agent-usage/probe-plan-usage.ts` — the one place that really did
  `require.resolve('@openai/codex/package.json')`, to spawn `bin/codex.js` with
  `process.execPath`. This diagnostic runs under Node, not Electron, so it now
  spawns the `codex` CLI on PATH (`.cmd` + `shell` on Windows).
- `libs/backend/agent-sdk/src/lib/detector/codex-native-binary-path.spec.ts` —
  its first test `require.resolve`d the real packages, which no longer exist in
  CI's `node_modules`. Retargeted onto the detected-CLI candidate, with a new
  "returns undefined when nothing is on disk" case. Probe order is no longer
  asserted by index, because candidates 2 and 3 depend on whether the packages
  happen to be installed.
- `apps/ptah-electron/src/config/packaged-deps.spec.ts` — the commit-1 guard is
  inverted: no `@openai/codex*` in any manifest, in `project.json`, or in the
  `asarUnpack` globs.
- `.github/dependabot.yml` — **deleted.** It tracked nothing but the codex
  group, and its `allow:` list is what kept dependabot from proposing updates
  for every other dependency. Emptying the patterns while keeping the file would
  have opened the floodgates; deleting it preserves today's behaviour exactly
  (dependabot alerts are unaffected — they do not come from this file).

### What it does NOT change

`resolveCodexNativeBinaryPath` and the whole `select-codex-executable` /
`CodexSelectionSnapshot` machinery stay as they are. `bundledCandidate()` is a
host-injected callback that now simply resolves nothing, which every caller
already handles. Candidates 1-3 of the resolver (asar `resourcesPath`,
`require.resolve` of the two packages) are unreachable while nothing is bundled,
but each costs one failed `require.resolve` and keeps working if a host ever
bundles again — ripping them out would risk the installed-CLI path for no
packaging gain. Likewise the onboarding panel's `source === 'bundled'` branches
are now unreachable but harmless; `provider-panel.component.ts:376` shows the
install block for `state === 'missing' && source !== 'bundled'`, so a user with
no Codex now gets the same install prompt as for the other CLI providers.

### Why a dev run cannot show this

The user asked to check the effect with a live dev instance. It cannot show it,
for three independent reasons:

1. This machine has Codex 0.172.0 installed globally
   (`%APPDATA%\npm\codex`), which is above the 0.165.0
   floor, so `selectCodexExecutable` picks the installed CLI and never looks at
   a bundle — before or after this change.
2. Dev does not exercise packaging at all. The asar/`resourcesPath` candidates
   only exist in a packaged app; in dev the resolver reaches the packages
   through `require.resolve` from `node_modules`.
3. Making `node_modules` actually lack the packages needs an `npm install`, and
   this worktree's `node_modules` is a junction to the primary checkout shared
   with every other worktree and session. Deleting a ~515 MB package from under
   concurrent sessions is not acceptable for a test.

The real evidence is therefore: CI (`npm ci` without the packages proves nothing
needs them to build, typecheck or test) plus `nx build ptah-electron` +
`validate-deps` locally, which show the generated/pruned manifest no longer
carrying `@openai/codex`. A full `electron:package` run is the only thing that
measures the installer delta.

## Commit 2 review

An independent logic review found no Critical issues and no runtime path that
breaks; it traced `selectCodexExecutable`, `CodexSelectionSnapshot` and every
`createNodeCodexExecutableProbes` caller for the "no bundle, nothing installed"
case. `bundle()` swallows a throw, `selectCodexExecutable` ends in
`CodexExecutableUnavailableError`, and the readiness reader
(`codex-readiness.reader.ts:182`), background runner
(`codex-background-runner.ts:167`) and lane adapter
(`codex-app-server-lane.adapter.ts`) each map that to a missing/not-installed
state.

Fixed from that review: `CodexExecutableUnavailableError` still told the user to
"update Ptah's bundled Codex", a remedy that no longer exists.

### Known follow-ups, deliberately not in this PR

- **`bundledCandidate` is only filtered to the bundle root in Electron.**
  `register-providers.ts:72`,
  `cli-engine/src/lib/codex-lane-runtime-composition.ts:105`,
  `codex-app-server-lane-binary.ts:22` and `scripts/codex-start-probe.ts:204`
  pass the unfiltered `resolveCodexNativeBinaryPath()`, which also probes npm
  global roots and the detected CLI path. Those hosts can therefore label a
  user's own global install as `source: 'bundled'`. Pre-existing, now the only
  way `bundled` can appear, and cosmetic: the path is real and runnable, only the
  label and the "using bundled Codex" wording are wrong. Passing
  `async () => undefined` there would be the strict fix, but it would also drop
  support for a Codex installed in a global root that is not on PATH — a real
  regression for those users. Left alone on purpose.
- **Dead-but-harmless `'bundled'` UI and strings:**
  `provider-panel.component.ts:155`, `codex-chat-turn-stream.ts:596`,
  `cli-matrix-rows.ts:379`, and the fixtures in
  `provider-panel.component.spec.ts:73`, `ready-connection-step.page.spec.ts:185`
  and `provider-readiness.derive.spec.ts`. They cover a state Electron can no
  longer reach but still pass, and the non-Electron hosts above can still produce
  it.
- **No packed-output check.** Nothing asserts what the installer actually
  contains, before or after this change. A `verify-packed-native.js`-style check
  for the absence of `app.asar.unpacked/node_modules/@openai/` is the real guard.

### Unrelated pre-existing failure seen while verifying

`codex-runtime.spec.ts` "registers the enabled skill catalog only while its chat
context is open" fails locally with "Codex context could not be opened". It fails
identically with this branch's changes reverted to `HEAD`, so it is not caused by
this work; it looks load-sensitive (it was run alongside a dev instance and a
build). CI is the arbiter.

## PR #1724

Touches `package.json` and `package-lock.json` only (0.171.0 -> 0.174.0 for all
eight packages). It conflicts with this branch on both files. After this merges
it must be rebased or recreated (`@dependabot recreate`); the recreated PR will
cover `@openai/codex` and the six platform packages, without the SDK. Not
touched from here.

## Approval record for the removal

The review guideline "never delete a capability that is not an approved
removal in `parity-inventory.md` or the lane preserve list" names an artifact
that does not exist for this task: the repository's `parity-inventory.md` files
belong to other tasks (`.ptah/specs/TASK_*/`), and none lists the bundled Codex
fallback. This section is the approval record for this change.

- Capability removed: Ptah's bundled Codex (`@openai/codex` and its six
  `@openai/codex-<platform>` binaries), used only as the fallback when no
  installed Codex is selected or the installed one is below
  `CODEX_MIN_SUPPORTED_VERSION`.
- Approved by: the user, in the session that produced PR #1736, after the
  trade-off in "Decision" and "Cost of the bundle" above ("yep lets drop it
  completely"). The earlier question about dropping it was rejected, not
  treated as approval.
- Preserved: Codex for users with the CLI installed; the resolver,
  `select-codex-executable` and `CodexSelectionSnapshot` are untouched.
