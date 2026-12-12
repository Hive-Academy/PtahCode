# Batch 1 worktree claims

## Files changed

Under `libs/backend/session-organization/src/lib/`

- `auto-link/bash-path-extractor.ts` and `auto-link/bash-path-extractor.spec.ts` filter inspection commands and test path resolution.
- `session-auto-link.service.ts` and `session-auto-link.service.spec.ts` distinguish tool evidence from resolved cwd and cover ownership, parent reconciliation, startup and open failures.
- `session-organization.store.ts` and `session-organization.store.spec.ts` repair direct parent matches transactionally and test scope and idempotence with SQLite.
- `session-organization.service.ts` logs repaired IDs, emits one capture change per workspace and catches repair failures.

## Exact inspection rules

- Git queries are `log`, `show`, `diff`, `status`, `grep`, `rev-parse`, `ls-files`, `cat-file` and `blame`. The same rules apply after a single `git -C <dir>`.
- Plain `git branch` and listing flags qualify. The flags are `--list`, `-l`, `--show-current`, `--all`, `--remotes`, `--verbose`, `--no-color` and short flags matching `^-[arv]+$`. Non-option patterns qualify with `--list` or `-l`.
- Shell utilities are `ls`, `cat`, `head`, `tail`, `pwd`, `echo`, `grep`, `rg`, `find`, `wc`, `stat` and `which`.
- A cd claim requires an immediate command joined by `&&` outside those lists. Relative resolution continues within the chain. Bare cd and other separators give no cd claim. Unknown commands still qualify. Git worktree add parsing is unchanged.

## Decisions and existing tests

The guard runs inside commitCapture against the write root and info.worktreePath for tool evidence only, including Ptah worktree creation and file writes. A successor resolving from cwd may share an owned checkout. Skips log both IDs. Direct task-write evidence is unchanged.

The change emitter is private, so the organization service wraps the store repair. Auto-link invokes it at ready startup and on open. Repair uses the removal path normalizer, matches direct children in the same workspace, clears only the parent's worktree and branch and updates its timestamp. Existing task links are outside the repair. Only the local store is affected.

Two existing extractor cases changed. The command-position case uses add instead of status to retain a positive assertion. The separator case drops bare cd results and uses commit to verify independent relative paths. No shared-worktree test or fake store required changes. No other scope deviations.

## Verification

Each command ran separately under the CLAUDE.md memory lock.

```sh
node scripts/verify.mjs --exec --task claim-0 -- npx jest --config libs/backend/session-organization/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/session-organization/src/lib/session-auto-link.service.spec.ts libs/backend/session-organization/src/lib/session-organization.store.spec.ts libs/backend/session-organization/src/lib/auto-link/bash-path-extractor.spec.ts
node scripts/verify.mjs --exec --task claim-1 -- npx tsc --noEmit --project libs/backend/session-organization/tsconfig.lib.json
node scripts/verify.mjs --exec --task claim-2 -- npx tsc --noEmit --project libs/backend/session-organization/tsconfig.spec.json
node scripts/verify.mjs --exec --task claim-3 -- npx eslint libs/backend/session-organization/src/lib/session-auto-link.service.spec.ts libs/backend/session-organization/src/lib/session-organization.store.spec.ts libs/backend/session-organization/src/lib/auto-link/bash-path-extractor.spec.ts libs/backend/session-organization/src/lib/session-auto-link.service.ts libs/backend/session-organization/src/lib/session-organization.store.ts libs/backend/session-organization/src/lib/auto-link/bash-path-extractor.ts libs/backend/session-organization/src/lib/session-organization.service.ts
```

- Jest passed 3 suites and 128 tests, with 0 failures.
- TypeScript passed both projects with 0 errors.
- ESLint exited 0 across 7 files with 0 errors and 3 max-lines warnings on the two services and store, all already above the limit. The module-boundaries rule skipped all 7 files because the project graph was uncached.
