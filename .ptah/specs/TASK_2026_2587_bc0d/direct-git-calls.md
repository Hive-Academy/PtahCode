# Direct Git calls: inventory

Rule for every call that starts `git` on a user workspace: `-c core.fsmonitor=false` on every call.
`-c safe.bareRepository=explicit` only when the parsed subcommand is on the read-only allowlist
(`libs/backend/platform-core/src/utils/git-host-options.ts`). An unknown subcommand gets only the
first option. The guard test `git-direct-calls.guard.spec.ts` fails on a new file that starts `git` without the
shared options. It checks each file, not each call.

`status` can refresh the index. It gets the bare repository option only when optional locks are
off: `--no-optional-locks` in the list, or `GIT_OPTIONAL_LOCKS=0` in the environment of the child
(`execGit` sets it). Other direct callers of `status` get the file monitor option only. `diff`,
`diff-files`, `diff-index` and `describe` can write the index even with optional locks off, so
they always get the file monitor option only.

## Calls that use the shared options

| File | Git subcommands | Route |
| --- | --- | --- |
| `libs/backend/vscode-core/src/utils/exec-git.ts` (`execGit`, `execGitBuffer`) | all | `gitHostOptionArgs` on both spawn paths |
| `libs/backend/platform-electron/src/git/task-cleanup.adapter.ts` | worktree (list, remove), symbolic-ref, status, ls-files, merge-base, show-ref, branch, rev-parse (`--git-common-dir`, through the worktree lease) | `withGitHostOptions` |
| `libs/backend/platform-cli/src/git/task-cleanup.adapter.ts` | same list as the Electron adapter | `withGitHostOptions` |
| `libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts` | rev-parse, merge-base, for-each-ref, diff (file monitor option only), ls-files | `withGitHostOptions` |
| `libs/backend/harness-sync/src/lib/gitignore/gitignore-writer.ts` | ls-files | `withGitHostOptions` |
| `libs/backend/harness-sync/src/lib/targets/retirement-proof.ts` | ls-files (`--error-unmatch`) | `GIT_HOST_BASE_OPTION_ARGS` only (file monitor option). The bare repository option is left out on purpose: an `unverifiable` answer can lead to a deletion in a workspace without a `.git` entry, and a Git directory with `core.worktree` as the workspace root is refused by that option. `retirement-proof.git-layout.spec.ts` runs this layout with real git. |
| `libs/backend/cli-agent-runtime/src/lib/capabilities/claude-approval.reader.ts` | rev-parse, ls-files, check-ignore (argv of the caller, with `-C <cwd>`) | `withGitHostOptions` |
| `apps/ptah-electron/src/services/review/review-command-runner.ts` | any argv that passed its own check; also rev-parse and remote get-url in `inspectCheckout` | `withGitHostOptions` when the command is `git` |
| `apps/ptah-electron/src/services/review/electron-review-environment.ts` | ls-tree, show | `withGitHostOptions` |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/inspect.ts` (`runGit`) | status (with `--no-optional-locks`), diff, log, branch | `withGitHostOptions` |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/grep-engine.ts` (`isGitWorkTree`, `canGitGrepSearchRoot`, `runGitGrep`) | rev-parse, check-ignore, grep | `withGitHostOptions` at the launch point; `buildGitGrepArgs` is unchanged |

Callers of `execGit` (git-info service, task specs, worktree helpers, child-worktree provisioner,
git namespace builder, cli-engine read runner, task-end hook composition) get the options from
`execGit` and need no change.

Real-git tests: `git-host-options.real-git.spec.ts` (vscode-core: linked worktree, hooks that start
Git in a bare repository, paths with a space, an apostrophe and `$`), `exec-git.real-git.spec.ts`,
`task-cleanup.adapter.real-git.spec.ts` in `platform-electron` and `platform-cli` (default runner,
linked worktree, hook-capable `worktree remove` and `branch -d`), `nav/git-host-options.spec.ts`
in `vscode-lm-tools` (inspect status, diff, log, branch and the git grep engine with a file monitor
probe), and the existing `worktree-change-tracker.spec.ts` (real repository).

## Calls that are not changed

| File | Git subcommand | Reason |
| --- | --- | --- |
| `apps/ptah-electron/scripts/package-local-production.js` | rev-parse, status | Build script. It runs on the checkout of the developer, not on a user workspace. |
| `apps/ptah-electron-e2e/src/support/git-scratch-repo.ts` | any (test setup) | Test support. It creates its own scratch repository. |
| `apps/ptah-electron/src/services/git-watcher.stress.harness.ts` | init, config (the status calls go through the service) | Stress harness. It runs on a scratch repository. |
| `scripts/**`, `tools/**` | various | Repository tooling. It runs on the checkout of the developer. |

The guard test has no exempt entry. Open PR 1974 adds `safe-git.ts`, which also starts `git`
directly. After that merge the guard fails for that file until it routes through
`withGitHostOptions` or gets an entry with a reason.

## Calls that are not Git

`gh` calls (`first-ci-result.collector.ts`, `github-pr-status.reader.ts`) start `gh`, not `git`.
