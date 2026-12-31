# Context — TASK_2026_2471_1722

Fix GitHub issue **#1722** of Hive-Academy/PtahCode: "Pre-push di-lint passes on trees
that CI di-lint rejects".

## Origin

The pre-push hook (`.husky/pre-push`, `npx nx run di-lint:lint`) passed on the tree of PR
#1721 head `d7a25581d0`, while CI run 47979967256 failed the same di-lint rule:
`libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts` injected
`AUTH_PROVIDERS_TOKENS.CHAT_SCOPE_PROVIDER_READER` and nothing registered that token. The
fix (`4de96760b2`, D-037 of TASK_2026_2428_322d) removed the injection.

The issue lists three unconfirmed candidates: worktree/shared-cache hash mismatch, scanner
sources outside the declared Nx inputs, and a cache entry from an earlier tree.

## What was measured (this task)

The incident tree itself cannot be replayed: the branch was deleted after merge and Nx
prunes cache entries after 7 days (the incident is 8 days old). What *was* measured, in the
task worktree `.claude-worktrees/pre-push-di-lint`:

1. **Baseline works.** `npx nx run di-lint:lint` and the direct
   `npx ts-node --transpile-only tools/di-lint/check-injects.ts` both pass on the clean tree;
   a scratch unregistered `@inject` in a new tracked-candidate file under `libs/**/src`
   makes both fail. So the declared inputs do cover ordinary source edits.
2. **False pass via a git-ignored file.** A git-ignored `.ts` file under `libs/**/src`
   (`tmp-scratch-*`) containing an unregistered `@inject` is read by the scanner (direct run
   FAILS) but is invisible to Nx's task hash: `nx run di-lint:lint` reported
   `Cache: 1/1 hit (100%)` and PASSED. Nx builds its file map from git, fast-glob walks the
   raw filesystem.
3. **False pass via a registration file outside `src/`.** `REGISTRATION_GLOBS` includes
   `libs/**/di/*.ts`, `libs/**/phase-*.ts`, `libs/**/register*.ts` and friends anywhere
   under `libs/`/`apps/`, but `tools/di-lint/project.json` only lists
   `{workspaceRoot}/libs/**/src/**/*.ts` and `apps/**/src/**/*.ts`. A registration in
   `libs/backend/agent-sdk/di/scratch-registration.ts` made the task PASS (and cached it);
   after deleting that file the same hash returned a 100% cache hit and PASS while the
   direct run FAILED.

Both reproductions are the same defect class: **the scanner's input set is wider than the
Nx cache key's input set**, so a cached PASS can be replayed for a tree that fails.

## Fix

- `tools/di-lint/check-injects.ts` scans only git-visible files (tracked + untracked,
  non-ignored) — the same file set a CI checkout has on disk and that Nx hashes. Sibling
  ratchet `tools/role-census` already enumerates with `git ls-files`.
- `tools/di-lint/project.json` inputs mirror every scanner glob, including the registration
  patterns outside `src/`.
- A `--self-test` assertion compares the scanner globs with the declared inputs, so a future
  drift fails `di-lint:self-test` (which CI runs before the lint).
- `.husky/pre-push` runs the check with `--skip-nx-cache`, so the gate can never be
  satisfied by a stale entry regardless of input drift. It runs `di-lint:self-test` first,
  the same order as CI.
- The checker fails closed: a scan that finds no source files throws (exit 2) instead of
  printing `di-lint OK: 0 @inject sites`, and the fallback to the raw filesystem scan
  (git unavailable) is logged.

## Constraints

- Do not weaken the rule or the CI gate.
- Memory-safe verification only: `npm run verify -- -t lint,typecheck -p di-lint`,
  `npx nx run di-lint:self-test`, `npx nx run di-lint:lint`.
- No `npm install`; node_modules is junctioned from the primary checkout.
