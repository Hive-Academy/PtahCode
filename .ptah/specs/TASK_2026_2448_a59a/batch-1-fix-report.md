# Batch 1 fix round

Read review-logic.md and applied the requested fixes under `libs/backend/session-organization/src/lib/`.

## Changes

- S1 and separator coverage in `auto-link/bash-path-extractor.ts` and its spec. A backward scan detects later work across &&, semicolons and newlines. Plain nested cd commands are neutral. Pipes and || end the scan. The existing separator test now expects a cd claim before work across semicolons and newlines while retaining independent relative resolution after both.
- M2 in the same files. Any argument containing > counts as possible work. The tokenizer preserves descriptor redirects like 2>&1. Removed find from shellQueries. Tests cover redirects, append, heredoc syntax and find with delete or exec.
- M3 in the same files. Skip leading environment assignments and Git options --no-pager, -P, --paginate, -c with a value and repeated -C with a directory. Tests cover queries and a mutation retaining the first -C path.
- M5 in `session-organization.store.ts`, `session-auto-link.service.ts` and both specs. hasOtherWorktreeOwner excludes self and other workspace roots, compares paths using the repair normalizer and stops at the first match without reading task links. An optional callback preserves both IDs in the skip log. Tests cover trailing slash variants, platform case rules, workspace isolation and self exclusion. The Write guard test now uses an owner path with a trailing slash.
- S2 repair, M4 retries and M6 stale ownership remain unchanged. Cwd-based handoffs still bypass the tool guard.

## Focused checks

```sh
node scripts/verify.mjs --exec --task claim-fix-0 -- npx jest --config libs/backend/session-organization/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/session-organization/src/lib/session-auto-link.service.spec.ts libs/backend/session-organization/src/lib/session-organization.store.spec.ts libs/backend/session-organization/src/lib/auto-link/bash-path-extractor.spec.ts
node scripts/verify.mjs --exec --task claim-fix-1 -- npx tsc --noEmit --project libs/backend/session-organization/tsconfig.lib.json
node scripts/verify.mjs --exec --task claim-fix-2 -- npx tsc --noEmit --project libs/backend/session-organization/tsconfig.spec.json
node scripts/verify.mjs --exec --task claim-fix-3 -- npx eslint libs/backend/session-organization/src/lib/session-auto-link.service.spec.ts libs/backend/session-organization/src/lib/session-organization.store.spec.ts libs/backend/session-organization/src/lib/auto-link/bash-path-extractor.spec.ts libs/backend/session-organization/src/lib/session-auto-link.service.ts libs/backend/session-organization/src/lib/session-organization.store.ts libs/backend/session-organization/src/lib/auto-link/bash-path-extractor.ts
```

- Jest passed 153 tests in 3 suites with 0 failures.
- TypeScript passed 2 projects with 0 errors.
- ESLint checked 6 files and exited 0 with 0 errors and 2 existing max-lines warnings in the auto-link service and organization store. The module-boundaries rule skipped all 6 files because the project graph was uncached.
- The platform-dependent case assertion ran on Linux. Windows was not run.
