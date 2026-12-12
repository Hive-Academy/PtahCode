# TASK_2026_2446_de7e batch 1

## Changes

- A. Task creation uses the caller's persisted workspace ID for the organization lookup and
  recorder hint, falling back to the session root when the ID is absent or blank. Child sessions
  can now declare a worktree root and find their main-repository row. The hook preserves the
  canonical worktree guard, logs missing worktrees and contains metadata and linking failures.
  Tests await the hook and cover the child, fallback and rejection cases.
- B. Manual close-out accepts in_progress, in_review and done, matching the automatic scan.
  Tests cover merged and open PRs, backlog refusal and disabled removal for unlinked tasks.
  Merge confirmation and the PR number cross-check remain mandatory when applicable.
- C. Updated the manual close-out sentence in CLAUDE.md to list all three eligible statuses.

## Files changed

- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts`
- `CLAUDE.md`
- `.ptah/specs/TASK_2026_2446_de7e/batch-1-report.md`

## Focused checks

```text
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts
PASS (exit 0)
Test Suites: 2 passed, 2 total
Tests:       2 skipped, 93 passed, 95 total

npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
PASS (exit 0, no diagnostics)

npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
PASS (exit 0, no diagnostics)

npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts
PASS with warnings (exit 0)
✖ 1 problem (0 errors, 1 warning)
```

The two skipped cases are Windows-only. Node warned about loading jest.config.ts as an ES
module. Jest completed both suites. ESLint reported the existing max-lines violation in
ptah-api-builder.service.ts (1227 counted lines, limit 700). A rule skipped all four files
because no cached ProjectGraph was available. Lint was therefore incomplete and not warning-free.
