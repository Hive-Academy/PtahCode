# Context: skip the jq-dependent gate specs when jq or bash is missing

## Problem

`apps/ptah-electron/src/config/sync-release-branch.spec.ts` runs workflow shell
steps (the Publish Electron gate and the close step use `jq`; all four shell
describes use `bash`). The spec is in the whole-tree list, so the pre-push hook
runs it. Git for Windows has bash but no `jq`, so on such a computer the hook
fails for a change that has nothing to do with the workflow.

## Decision

- A capability check at the top of the spec: `bash` must run, and `jq` must be
  on the PATH for the tests that use it.
- Missing tool on a developer computer: only the tests that run a shell step
  that needs it are skipped, with the reason in the test name
  (`[skipped: jq not found on this computer; CI runs it]`). Text-only tests of
  the same describes still run.
- `CI` set (not empty, not `false`): never skipped. Each such test fails with a
  message that names the missing tool, so a runner without `jq` is a red check.

## Proof (author-run; "no jq" = a PATH folder of symlinks to the needed tools without jq)

- Normal computer (jq and bash present): `jest --runTestsByPath` of the spec and `publish-release-rerun.spec.ts`: 50/50.
- `env -u CI PATH=<folder> node node_modules/jest/bin/jest.js ... <spec>`: 18 skipped, 23 passed, 0 failed.
- `CI=true PATH=<folder> ...`: the same 18 tests fail with the clear message.
