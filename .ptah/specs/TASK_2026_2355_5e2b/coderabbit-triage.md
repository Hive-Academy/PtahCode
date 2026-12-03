# CodeRabbit triage for PR #1553

The path and line column uses the review location. The reply cites the current code.

| # | Thread ID | Path and line | Verdict | Reply |
| --- | --- | --- | --- | --- |
| 1 | `PRRT_kwDOPngTds69Rx3D` | `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts:158` | VALID-fixed | The checkout journal now stores the accepted child start ID in `child-worktree.provisioner.ts:357`. The resume check at line 148 rejects a different start, and shared reconciliation in `worktree-mutation.ts:365` also fences the checkout from generic add and remove calls. |
| 2 | `PRRT_kwDOPngTds69Rx3F` | `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts:288` | VALID-fixed | `session-spawner.service.ts:728` bounds the recovery lease wait with `spawnQueueTimeoutMs`, and disposal aborts it at line 1997. A timeout returns the existing start ID so the interrupted attempt can be retried. |
| 3 | `PRRT_kwDOPngTds69Rx3J` | `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts:385` | VALID-fixed | `child-worktree.provisioner.ts:419` keeps the start-owned journal through provider provisioning. Success clears it after provider acceptance at `session-spawner.service.ts:1273`, and a failed rollback keeps it available for reconciliation. |
| 4 | `PRRT_kwDOPngTds69Rx3O` | `libs/backend/cli-agent-runtime/src/lib/session-children/session-child.registry.ts:342` | VALID-fixed | `session-child.registry.ts:694` removes the successor without signaling slot availability while it restores the predecessor. The regression test verifies that ordinary removal still releases the slot. |
| 5 | `PRRT_kwDOPngTds69Rx3T` | `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:655` | VALID-fixed | `session-spawner.service.ts:659` rechecks parent liveness after loading skills, before requesting admission. The regression ends the parent during the read and verifies that Git and the provider are never called. |
| 6 | `PRRT_kwDOPngTds69Rx3W` | `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:1168` | VALID-fixed | `session-spawner.service.ts:1773` cancels admission when a parent stops a child during provider setup. After MCP root retention, the launch path rechecks cancellation and runtime ownership and releases a late retain during rollback. |
| 7 | `PRRT_kwDOPngTds69Rx3b` | `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2790` | VALID-fixed | `session-child-start.store.ts:93` returns whether the record was written. `session-spawner.service.ts:803` checks that result before routing to checkout, while line 2856 keeps the in-memory path for hosts without a store. |
| 8 | `PRRT_kwDOPngTds69Rx3f` | `libs/backend/review-core/src/lib/context/review-worktree.service.ts:81` | VALID-fixed | The PR-head probe, fetch, and SHA verification now run before the lease at `review-worktree.service.ts:69`. The lease still covers stale-attempt cleanup and worktree creation. |
| 9 | `PRRT_kwDOPngTds69Rx3h` | `libs/backend/task-specs/src/lib/task-writer.service.ts:490` | VALID-fixed | `task-writer.service.ts:469` checks existing IDs before enforcing capacity at line 487. New IDs receive a capacity error until records expire, and a retry of a retained ID returns the existing result. |
| 10 | `PRRT_kwDOPngTds69Rx3k` | `libs/backend/vscode-core/src/utils/exec-git.ts:851` | VALID-fixed | `exec-git.ts:849` catches failures from spawn observers, including rejected promises. A failing observer leaves the Git result intact. |
| 11 | `PRRT_kwDOPngTds69Rx3n` | `libs/backend/vscode-core/src/utils/exec-git.ts:1021` | VALID-fixed | `exec-git.ts:1022` invokes the close observer before releasing the Git slot and isolates observer failures. The regression verifies the first result and the next queued Git command both settle. |
| 12 | `PRRT_kwDOPngTds69Rx3p` | `libs/backend/vscode-core/src/utils/worktree-mutation.ts:51` | VALID-fixed | `worktree-mutation.ts:51` detects an unsupported NUL-terminated worktree listing before add or removal and reports Git 2.36 as the minimum. The admin add diagnostic uses the same minimum at `agent-worktree-admin.ts:137`. |
| 13 | `PRRT_kwDOPngTds69Rx3r` | `libs/backend/vscode-core/src/utils/worktree-mutation.ts:93` | VALID-fixed | `worktree-mutation.ts:95` requires matching host and PID scope before consulting local PID evidence. Foreign and legacy tickets remain queued, and the same scope check protects interrupted checkout reconciliation. |
| 14 | `PRRT_kwDOPngTds69Rx3v` | `libs/backend/vscode-core/src/utils/worktree-mutation.ts:259` | VALID-fixed | `worktree-mutation.ts:287` fences the unresolved branch and the separate same-target guard still applies. A new branch at a different path can proceed with the original journal intact. |
| 15 | `PRRT_kwDOPngTds69Rx3z` | `libs/backend/vscode-core/src/utils/worktree-mutation.ts:267` | VALID-fixed | `worktree-mutation.ts:299` stages the complete JSON and publishes it via an exclusive hard link. The regression covers partial staging and preserves an existing attempt. |
| 16 | `PRRT_kwDOPngTds69Rx32` | `libs/backend/vscode-core/src/utils/worktree-node-modules.ts:245` | VALID-fixed | `worktree-node-modules.ts:207` resolves the remote fetch mapping and honors `checkout.defaultRemote` for multiple candidates. The worktree add at line 312 sets upstream tracking, verified with a real Git repo. |
| 17 | `PRRT_kwDOPngTds69Rx3-` | `libs/backend/vscode-core/src/utils/worktree-node-modules.ts:340` | VALID-fixed | `worktree-node-modules.ts:391` checks the worktree status before unlinking the verified dependency link during unforced removal. A dirty worktree keeps its link. |
| 18 | `PRRT_kwDOPngTds69Rx4C` | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:1004` | VALID-fixed | `tasks-namespace.builder.ts:1004` reports `unknown` for readiness timeouts with a caller-supplied request ID. A generated ID still reports `no-claim`. |

## Changed files

- `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.integration.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-child-start.store.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-child-start.store.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-child.registry.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-child.registry.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`
- `libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts`
- `libs/backend/review-core/src/lib/context/review-worktree.service.ts`
- `libs/backend/task-specs/src/lib/task-writer.create-race.spec.ts`
- `libs/backend/task-specs/src/lib/task-writer.service.ts`
- `libs/backend/vscode-core/src/services/git-info.service.ref-guard.real-git.spec.ts`
- `libs/backend/vscode-core/src/services/git-info.service.spec.ts`
- `libs/backend/vscode-core/src/services/git/agent-worktree-admin.ts`
- `libs/backend/vscode-core/src/utils/exec-git.spec.ts`
- `libs/backend/vscode-core/src/utils/exec-git.ts`
- `libs/backend/vscode-core/src/utils/process-start-time.ts`
- `libs/backend/vscode-core/src/utils/worktree-mutation.spec.ts`
- `libs/backend/vscode-core/src/utils/worktree-mutation.ts`
- `libs/backend/vscode-core/src/utils/worktree-node-modules.spec.ts`
- `libs/backend/vscode-core/src/utils/worktree-node-modules.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
- `.ptah/specs/TASK_2026_2355_5e2b/coderabbit-triage.md`

## Verification

All Jest runs used `npx.cmd jest --config <project config> --runInBand --coverage=false --runTestsByPath <specs>` and ran serially.

- `review-core/jest.config.ts` — `review-worktree.service.spec.ts` and `review-context.spec.ts`, 27 tests passed.
- `task-specs/jest.config.ts` — `task-writer.create-race.spec.ts`, 6 tests passed.
- `vscode-lm-tools/jest.config.ts` — `tasks-namespace.builder.spec.ts` and `git-namespace.builder.spec.ts`, 143 tests passed.
- `vscode-core/jest.real-git.config.ts` — `git-info.service.ref-guard.real-git.spec.ts`, 10 tests passed.
- `vscode-core/jest.config.ts` — `exec-git.spec.ts`, `worktree-mutation.spec.ts`, `worktree-node-modules.spec.ts`, and `git-info.service.spec.ts`, 299 tests passed.
- `cli-agent-runtime/jest.config.ts` — `child-worktree.provisioner.spec.ts`, `child-worktree.provisioner.integration.spec.ts`, `session-child-start.store.spec.ts`, `session-child.registry.spec.ts`, `session-spawner.service.spec.ts`, `session-spawner.start-guard.spec.ts`, `session-spawner.succession.spec.ts`, and `session-spawner.accounts.spec.ts`, 645 tests passed.
- `npx.cmd eslint <changed TypeScript files>` — exit 0, with three existing `max-lines` warnings in `session-spawner.service.ts`, `task-writer.service.ts`, and `tasks-namespace.builder.ts`.
- `npx.cmd ts-node --transpile-only tools/degradation-audit/check-degradation.ts` — exit 0, 0 unsuppressed sites. An initial run found a misplaced spawn-observer marker, which was moved before the passing rerun.
- `npx.cmd tsc --noEmit --project <tsconfig>` — passed for `apps/ptah-electron/tsconfig.app.json`, `apps/ptah-extension-webview/tsconfig.app.json`, `libs/backend/platform-electron/tsconfig.lib.json`, `libs/backend/platform-cli/tsconfig.lib.json`, and `libs/backend/cli-engine/tsconfig.lib.json`.
- `git diff --check` — passed.

Native skill discovery was unavailable in this Codex lane. Source inspection used Ptah reads and native `rg` and PowerShell for targeted fallback reads.

The Git compatibility fix sets an explicit Git 2.36 minimum for managed worktree operations. Atomic journal publication requires hard-link support in the Git common directory. Tickets with unverified scope remain queued. Older Ptah processes sharing the directory still use their existing PID rules. Cross-host behavior was covered by simulated foreign tickets and checkout scopes. Legacy child journals without an accepted start ID cannot be resumed by a child start.

