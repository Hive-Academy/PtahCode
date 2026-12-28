# B6c-F: fix round for the review of B6c

Read first, all binding: briefs/common.md, decisions.md (newest entry wins: Z2, Z3, AA1-AA5), code-logic-review-b6c.md (complete), briefs/B6c.md, implementation-plan.md sections
4.10 and 5.1.

Write set, nothing else: the write set of B6c, plus libs/backend/vscode-core/src/services/workspace-aware-state-storage.ts and its spec, and reports/B6c.md.
Do not change permission-write-sites.spec.ts (Z3).

- S1 (AA2): after the active folder of two is removed, begin and commit must succeed for the remaining folder and for a third folder. Keep the check for a change during preparation.
- S2: the record of the added folder is set before `addFolder`; each undo step has its own `try`; the reply gives the real active path. After a failed attempt the folder list, the lifecycle
  folder, storage and the origin token are the same as before the attempt.
- M1: `setActiveFolder` that has no effect is a failure and runs the rollback. Compare paths with the same rule as the rest of the file, not as raw text.
- M2: a small operation on the storage proxy that clears only the active path. No context is disposed.
- M3: check for a shared preparation again directly before `addWorkspace`.
- M5: `activation` without `pickOnly: true` on `workspace:addFolder` gives INVALID_PARAMS before the dialog.
- Minor 1 (AA4), 2 (keep the failed terminal outcome with its error text), 3 (REMOTE_FORBIDDEN stays a coded error after the dialog), 4 (log commit, failure, rollback and rollback errors:
  activation ID, state and reason only, no path), 6 (remove `invalidateActivationForWindow`; `onWindowDestroyed` is the only way).

Calls without the new fields keep the results, errors and effect order of `main`.
For each point add a test that fails without the fix and follows the sequence of the review. For S1, S2, M1 and M2 use the real coordinator, manager and storage proxy. Use a provider double
that has the real event order and listeners that throw. If the lint boundary rules allow the real ElectronWorkspaceProvider in the spec, use it; otherwise say so in the report.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task B6cF-<name> -- <command>`): JEST for the changed specs of each project plus
permission-write-sites.spec.ts, `npx tsc --noEmit` with tsconfig.lib.json and tsconfig.spec.json of vscode-core, rpc-handlers and (if changed) shared, `npx eslint <changed files>`.
Report: add a section "Fix round" to reports/B6c.md: one row for each point (fix, test name), check results with counts, open points. Write no real home path in it.
