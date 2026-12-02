# Batch 1 implementation report

## Changes

- <worktree>/libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts
- <worktree>/.ptah/specs/TASK_2026_2376_e01a/implementation-report.md
- <worktree>/libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts

The one-shot runner admits an explicit auth selection when shared health has status `error` and carries the exact legacy Codex native-runtime-required message. OAuthProxyStrategy emits that message for legacy main-chat Codex auth, and SdkAgentAdapter stores it before CLI detection. The existing module loader, CLI resolution and launch paths execute for the selected credentials. The launch gate still refuses the stale Codex placeholder before the SDK call and submission callback. Implicit queries and other shared health failures still use the existing admission check. Credential clearing and provider reporting retain their existing paths.

## Verification

Node `v24.15.0` was verified. The first regression command exited 1 in TypeScript checking because the new fixture used `error` instead of `errorMessage`. The fixture was corrected before editing production code.

```sh
PATH=<node24>/bin:$PATH node node_modules/.bin/jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts -t 'launches explicit Anthropic Setup auth'
```

Exit 1. On the original runner, the regression threw `SdkError: SDK not available (status: error). Codex chat requires a host with the native Codex runtime.` before SDK launch.

```sh
PATH=<node24>/bin:$PATH node node_modules/.bin/jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts
```

Exit 0. Test Suites: 1 passed, 1 total. Tests: 71 passed, 71 total The new tests cover explicit Anthropic token delivery and selected-provider submission, implicit rejection, unrelated health errors, module and CLI launch failure propagation, and explicit stale Codex refusal.

## Constraints and decisions

The exception is limited to the exact shared legacy-auth error and leaves SDK launch as the runtime check. Tests exercise SDK boundaries through the existing mocks. This lane used Electron-first worktree code and ran focused Jest only. Packaged Electron rehearsal, scoped coordinator checks and independent review remain outside this lane. The workspace-bound `ptah_inspect` rejected the worktree, so reads, edits and Jest used the explicit native worktree path. No installs, Nx, verify, builds, settings edits, Git mutations or cleanup were performed.
