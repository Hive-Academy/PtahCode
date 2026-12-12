# TASK_2026_2441_189e — Seed worktree provenance at startup and prune the owners map

Follow-up of the task-sources program (TASK_2026_2412_64ac), Phase 0. Source: finding F-2
(Minor) in `.ptah/specs/TASK_2026_2420_ca52/code-logic-review-r3.md`.

## Evidence (verified on main at 9dd5f545e1)

- Provenance lives in the module map `owners` in
  `libs/backend/vscode-core/src/utils/worktree-registration.ts:8`. It is filled only by
  `rememberWorktreeListing` (`:16-27`), `rememberOpenedTaskWorktree` (`:30-43`),
  `rememberRemovedTaskWorktree` (`:45-49`) and `beginWorktreeRemoval` (`:64-73`).
- `rememberOpenedTaskWorktree` runs only when a folder is opened during the session:
  `apps/ptah-electron/src/menu/application-menu.ts:261`,
  `libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts:243` and `:289`.
- Startup restore does not call it: `apps/ptah-electron/src/activation/workspace-restore.ts:76-89`
  calls `restoreWorkspaces` and `setWorkspaceFolders` only (also for the CLI workspace path).
- Impact: a worktree folder open at startup, never listed, removed outside Ptah, and then
  recreated as a bare directory is classified `ordinary` and admitted as a plain open folder
  (`libs/backend/rpc-handlers/src/lib/handlers/task-root-admission.ts:66-73`). The effect is a
  read-only view of an empty directory, with no stale task data.
- The map has no `delete` call. Only `removing.delete` exists (`:70`). `owners` grows for the
  life of the process.

## Acceptance criteria

1. Every folder restored at startup (persisted folders and the CLI workspace path) goes through
   `rememberOpenedTaskWorktree` before the host publishes it.
2. A restored linked worktree that is then removed outside Ptah and recreated as a bare
   directory is denied by guarded admission.
3. `owners` entries are pruned when their folder closes and no other open folder or recent
   listing needs them. A removed worktree keeps its entry while it can still be requested
   (keep the R2-2 guarantee from TASK_2026_2420_ca52).
4. Specs cover the startup seed and the prune.

## Suggested fix

Call `rememberOpenedTaskWorktree` for each entry of `validFolders` in `workspace-restore.ts`
before `setWorkspaceFolders`. Export a `forgetTaskWorktree(folder)` helper and call it from the
workspace remove-folder path. Keep the entry when `removing` holds the key.

## Scope

`libs/backend/vscode-core` (worktree registration), `apps/ptah-electron` (workspace restore),
`libs/backend/rpc-handlers` (remove-folder path, specs).
