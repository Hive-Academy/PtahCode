# TASK_2026_2355_5e2b — Child-session start failures

Branch `fix/child-session-start`. Follows TASK_2026_2353_7e1a (#1540, merged), which raised
`WORKTREE_GIT_TIMEOUT_MS` from 5 to 30 min.

## Evidence (2026-11-29)

- D: is a 5400 rpm HDD. A full worktree checkout (15,320 files) took 13–25 min under load.
- `ptah_session_start` provisions with `git worktree add -b <branch> <path> <baseSha>`
  (`libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts`,
  `addAndVerify` ~l.228). The 5 min timeout killed git mid-checkout. The worktree stayed
  registered and locked ("initializing"), with a stale `index.lock` and an empty index.
- `rollbackPartial` (~l.294) runs `git worktree remove --force` once. That fails on a locked
  worktree (needs `worktree unlock` or `--force --force`), so `branch -D` fails too. Result:
  orphan worktrees and branches, and the error "Rollback incomplete".
- Two concurrent `ptah_session_start` calls ran their checkouts at the same time on the same disk.
- The Sessions panel showed no queued, provisioning or failed starts. One failed start
  (session b524c952) disappeared from `ptah_session_status`, not even listed as failed.
- Memory admission (`session-memory-admission.ts`, SharedMemoryGate + os.freemem) admitted the
  start at once. The failure came later, at provisioning. The user asked what lets a queued start
  continue when memory becomes free.
- `ptah_task_create` timed out under load.
- No code creates or removes the `node_modules` link for a worktree. The safety rule exists only
  in agent memory: remove the junction FIRST (`cmd /c rmdir <wt>\node_modules`, no `/s`), then
  remove the worktree, and confirm main `node_modules/.bin` still has its entries. A recursive
  removal through the junction can empty the main checkout's `node_modules`.

- `ptah_git_worktree_add` returned "The operation timed out" (about 13:45 local) while the
  worktree was still being created. `git worktree list` showed it "locked" with no files for about
  1 minute, then complete. A timeout result is therefore not a failure: a caller that retries or
  rolls back on that timeout acts on a worktree that is still in creation. The same applies to the
  child-session provisioner.
- Machine load was high at the time (1.9 GB of 13.9 GB free during a 5.8 GB Ollama model load).
  Start-time timeouts must not treat "slow" as "failed".

## Files owned by another live task (do NOT edit without asking the coordinator)

TASK_2026_2354_d7a8 (feat/auto-lane-routing) edits:
- `libs/backend/lane-routing/**` and `libs/backend/rpc-handlers/src/lib/chat/host-routing/**`;
- in `libs/backend/vscode-lm-tools/src/lib/code-execution`: route-namespace.builder, the
  protocol-dispatcher spawn case, agent-namespace.builder, mcp-response-formatter, and the types.ts
  spawn signatures;
- in `libs/backend/cli-agent-runtime`: agent-process-manager.service.ts (spawn result routing) and
  lane-completion-outcome.ts;
- in `libs/shared`: agent-process.types.ts and rpc-agents.types.ts;
- the libs/frontend/chat settings decision-model row and the decision-matrix page;
- `apps/ptah-electron/src/di/expected-resolvable.ts`.

## Scope

1. Rollback: handle a locked partial worktree (unlock, then remove; clear a stale
   `index.lock` only when no git process owns it), then delete the branch. Report a partial
   rollback precisely.
2. Shared links: one helper that creates the `node_modules` link (junction on Windows, symlink
   elsewhere) when a worktree is made, and removes ONLY the link before any worktree removal,
   on every create and remove path (child sessions, `ptah_git_worktree_add/remove`, task
   close-out cleanup, agent worktree admin). Guard: never recurse through the link.
3. Serialize sibling worktree checkouts in one repository (one checkout at a time).
4. Sessions panel: show queued (with the reason: memory or slot), provisioning (with progress
   if available) and failed starts (with the error), and let the user cancel a queued start.
5. Keep failed start records in `ptah_session_status` (as finished/failed with the reason).
6. Explain and test queue admission: what wakes a queued start when memory becomes free.
7. `ptah_task_create` timeouts under load: find the cause and fix it, or bound and report.
8. Document the worktree link rule in CLAUDE.md (create, remove link first, verify).

## Constraints

- Electron first. The renderer is `apps/ptah-extension-webview`.
- Slow disk, low RAM. Lanes run focused checks only.
- Do not edit `exec-git.ts` timeouts (done in #1540).
