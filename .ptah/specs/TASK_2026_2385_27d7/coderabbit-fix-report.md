# CodeRabbit fix report for PR #1626

Reviewed all 14 findings against head `38e3e4c6bd`, the D9 scope split, and the round-two logic review. Fixed 12, rejected one, and deferred one.

| CR id | Verdict | One-line rationale | Files changed | Test added or adjusted |
| --- | --- | --- | --- | --- |
| CR-1 | VALID-FIXED | Linux matching is case-sensitive, and the CLI completion writer folded the stored lane path. Preserve the reported path on case-sensitive hosts. | `lane-completion-outcome.ts`, corresponding spec | Simulate Linux on Windows and assert the recorded mixed-case directory. |
| CR-2 | VALID-FIXED | A successful ledger result requires a successful worktree listing to supply complete roots. | `task-end-hook-composition.ts`, corresponding spec | Rejected Git promise and nonzero Git exit both yield an unavailable read. |
| CR-3 | VALID-FIXED | The matcher trusts exact roots, so a present historical path requires a fresh Git common-directory identity check. | `task-end-hook-composition.ts`, corresponding spec | A reused path in a different repository is excluded. The existing removed-path fixture still checks historical attribution. |
| CR-4 | VALID-FIXED | Exact-root SQL allowed a taskless event through even when another known worktree linked its session to a competing task. | `skill-task-grade.store.ts`, corresponding spec | Conflicting links across the known main and linked checkout exclude the taskless event. |
| CR-5 | VALID-FIXED | A delimiter with trailing text was treated as a closing fence, exposing example verdicts. | `spec-extractor.ts`, corresponding spec | A verdict after a backtick run with an info string stays inside the fence. |
| CR-6 | INVALID | The existing suffix pattern consumes `-rereview.r2` and `-rereview-2`, and its chain normalization already produces `code-review`. | `spec-extractor.spec.ts` only | Pin both examples against the existing filename grammar. |
| CR-7 | VALID-FIXED | Lexical order let judge rounds use all 64 slots before a final work review could be read. | `spec-extractor.ts`, corresponding spec | A rejecting final review takes precedence with 64 passing judge artifacts. |
| CR-8 | DEFER | Replacing an already-persisted cancelled fallback requires verdict provenance and replay semantics beyond PR 1a's one-time reconciliation contract. | — | — |
| CR-9 | VALID-FIXED | The latest modification time could favor a superseded review in the same chain. | `spec-extractor.ts`, `spec-harvester.service.ts`, harvester spec | Touch round 1 after round 2 and verify the non-CLI grade follows round 2 in the absence of a batch verdict. |
| CR-10 | VALID-FIXED | Counting superseded passing rounds hid the unique winning review for a CLI grade. | `spec-extractor.ts`, `spec-harvester.service.ts`, harvester spec | Two passing rounds yield round 2 as the CLI grade's source and findings reference. |
| CR-11 | VALID-FIXED | A refused grade could leave a matching success marker even when ownership might later be resolved. | `spec-harvester.service.ts`, corresponding spec | Refuse the first write, assert no marker, and succeed on identical fingerprints at the next attempt. |
| CR-12 | VALID-FIXED | A bound but unavailable ledger leaves attribution data incomplete. Pause grade writes, pruning, and marker updates until it recovers. | `spec-harvester.service.ts`, corresponding spec | A timeout after successful harvest preserves the marker and bypasses pruning. |
| CR-13 | VALID-FIXED | The scanner accepts non-hidden directory names, while two close-out entry points required numbered IDs. Both now share path-segment validation. | `task-close-out.service.ts`, `task-pr-reconciler.service.ts`, corresponding specs | A named legacy carrier passes both entry points. Close-out still rejects traversal and separators. |
| CR-14 | VALID-FIXED | Task-wide skipping hid later merges. Reconcile the newest linked branch and deduplicate using the verified repository, task, and PR number. | Scan, reconciler, SQLite store, store interface, Electron activation and integration wiring and specs | Resume both stored runs, reconcile a newer PR with an older completed PR on the same carrier, and skip a verified same-PR close-out. SQLite asserts exact matches and misses. |

## Coordinator reply for CR-6

`reviewRound` already matches the whole `-rereview.r2` suffix, leaving `code` as the base and appending `-review`. Both `code-rereview.r2.md` and `code-rereview-2.md` therefore resolve to the same chain as `code-review.md`, which the focused fixture confirms.

## Coordinator reply for CR-8

Agreed that a later merge can leave an earlier cancelled fallback in place. `reconcileTaskEvents` selects and updates only rows with `reconciled_at IS NULL`, and the PR 1a design keeps the carrier fallback while automatic reconciliation skips cancelled carriers. Defer correction of persisted verdicts to PR 1b's run-bound harvest checkpoint work, where replay can distinguish a provisional carrier decision from a merge-backed decision.

## Implementation notes

- Existing lane rows with already-folded Linux paths have no trustworthy original casing. The forward fix preserves the original spelling on new rows and leaves repository matching case-sensitive.
- Same-chain round selection precedes grade evidence selection. Non-CLI evidence still uses modification time for the surviving reviews across distinct chains.
- Stored runs still resume independently of carrier validity. The carrier scan may also look up a PR for the newest usable linked branch, with a verified PR-number check before starting close-out.
- No matching CLI implementation skill was available in the workspace skill catalog. The agent-lanes skill covers spawning and resuming agents.

## Changed files

- `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts`
- `apps/ptah-electron/src/activation/task-end-hook.activation.ts`
- `apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts`
- `apps/ptah-electron/src/di/task-end-hook-composition.spec.ts`
- `apps/ptah-electron/src/di/task-end-hook-composition.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`
- `libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts`
- `libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts`
- `libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts`
- `libs/backend/skill-synthesis/src/lib/spec-extractor.ts`
- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts`
- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts`
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts`
- `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts`
- `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts`
- `libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts`
- `.ptah/specs/TASK_2026_2385_27d7/coderabbit-fix-report.md`

## Verification

Final results were 302 passed and 1 skipped across 11 Jest suites, 8 TypeScript project checks with no diagnostics, and degradation audit TOTAL 0. Commands ran sequentially from the requested worktree. The first Jest pass identified fixture expectations that were corrected before the rerun. Electron typechecks retried with a 4 GiB Node heap cap after hitting the default heap limit.

### Initial checks

```powershell
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts
```

Exit 1. Suites 1 failed, 2 passed, 3 total. Tests 2 failed, 1 skipped, 159 passed, 162 total.

```powershell
npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts
```

Exit 1. Suites 1 failed, 3 passed, 4 total. Tests 1 failed, 71 passed, 72 total.

```powershell
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/task-end-hook-composition.spec.ts apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts
```

Exit 1. Suites 1 failed, 2 passed, 3 total. Tests 1 failed, 46 passed, 47 total.

```powershell
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
```

Exit 1. Suites 1 failed, 1 total. Tests 0 total.

```powershell
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

Exit 1. Node ran out of heap before reporting TypeScript diagnostics.

```powershell
npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json
```

Exit 1. Node ran out of heap before reporting TypeScript diagnostics.

```powershell
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
```

Exit 0. TOTAL 0 unsuppressed sites.

### Reruns

```powershell
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts
```

Exit 1. Suites 1 failed, 2 passed, 3 total. Tests 1 failed, 1 skipped, 160 passed, 162 total.

```powershell
npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts
```

Exit 0. Suites 4 passed, 4 total. Tests 72 passed, 72 total.

```powershell
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/task-end-hook-composition.spec.ts apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts
```

Exit 0. Suites 3 passed, 3 total. Tests 47 passed, 47 total.

```powershell
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
```

Exit 0. Suites 1 passed, 1 total. Tests 22 passed, 22 total.

```powershell
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
$env:NODE_OPTIONS = '--max-old-space-size=4096'; npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

Exit 0. No TypeScript errors.

```powershell
$env:NODE_OPTIONS = '--max-old-space-size=4096'; npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

### Final skill-synthesis and audit pass

```powershell
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts
```

Exit 0. Suites 3 passed, 3 total. Tests 1 skipped, 161 passed, 162 total.

```powershell
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
```

Exit 0. No TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.spec.json
```

Exit 0. No TypeScript errors.

```powershell
npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
```

Exit 0. TOTAL 0 unsuppressed sites.

## B1 fix

Both MCP schemas now apply the task-end-hook single-folder-segment rule locally. Both specs cover `TASK_2026_AGENT_BUDGET` and retain the traversal refusal case.

Changed files

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.spec.ts`
- `.ptah/specs/TASK_2026_2385_27d7/coderabbit-fix-report.md`

Focused checks

- Jest passed both suites and all 7 tests. Node emitted an ES module loading warning for the Jest config.
- TypeScript passed for `libs/backend/vscode-lm-tools/tsconfig.lib.json`.
- ESLint passed for all four changed TypeScript files.

