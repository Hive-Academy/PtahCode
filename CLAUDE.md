# CLAUDE.md

## STRICT: Verification commands (memory-safe)

Wide test runs exhaust the developer machine's RAM. These rules are mandatory for the main
agent, every subagent and every CLI lane. Repeat them in any task prompt you hand to a lane.

- Pull-request CI is the full verification gate (see "Two-level check"). Locally, verify only the
  changed files with `npm run verify` and its filters (CLI lanes: focused checks only). Without
  filters it runs `nx affected -t lint test typecheck --base=main`.
  - In a worktree, `npm run verify` and the pre-push hook use `NX_DAEMON=false` so no daemon
    stays alive there;
    set `NX_DAEMON=true` to override.
  - Only some projects or targets: `npm run verify -- -p A,B` / `npm run verify -- -t test -p A`.
  - Extra Nx or Jest flags go after a second `--`: `npm run verify -- -p A -- --testPathPatterns=foo`.
  - `typecheck` does not compile Angular templates. After a template change run
    `npm run verify -- -t typecheck-templates -p ptah-extension-webview` (`ngc --noEmit`, about
    90 s and 2 GB). It also checks the templates of each lib that the renderer imports. It is not in
    the default target list.
- `npm run verify` takes a machine-wide FIFO heavy slot (default and maximum 3).
  `--exec --light` opts exact focused commands below into a separate `light/` FIFO
  with 2 slots and no settle delay. All other commands remain heavy, including unknown
  arguments. `--light` requires `--exec`; it cannot be used with `--status` or `--check-token`.
  Both pools default to a 12 GiB free-memory floor, reserving 4 GiB per heavy holder and
  2 GiB per light holder younger than 30 s, plus startup reserves for vacant opposite-pool
  slots that could start concurrently. Under pressure, the oldest overdue ticket across
  both pools that its own pool can start (only memory holds it) pauses newer opposite
  starts using its recorded floor (the caller's floor for legacy tickets). An empty lock
  can still start a check.
  `node scripts/verify.mjs --status` shows both pools, queues and free memory;
  `--check-token` recognizes heavy holders only. Dead or 120-minute-old slots are reclaimed.
  Do not message other sessions about a "slot". `PTAH_VERIFY_SLOTS` caps heavy concurrency
  at 3; `PTAH_VERIFY_MIN_FREE_GB` defaults to 12. Heavy settle is off by default;
  an explicit `PTAH_VERIFY_SETTLE_SEC` applies only to heavy checks.
- `npm run verify` runs lint/typecheck with 2 Nx tasks (override with
  `PTAH_VERIFY_LINT_PARALLEL`) before tests with 1 Nx task and 2 Jest workers
  (`jest.preset.js`). Both phases run and report failures. Do not raise the test caps or
  `nx.json` `parallel: 1`: Nx tasks, Jest workers and lock slots multiply. Run any
  other heavy command under the same lock:
  `node scripts/verify.mjs --exec --task <name> -- <command> [args...]`.
- Test, lint and typecheck results are cached in one Nx cache that the main checkout and every
  worktree share (`~/.nx/<workspace-id>/`). A check that main already passed is a cache hit.
  Do not set Nx’s `cacheDirectory` or `NX_CACHE_DIRECTORY`: that turns the sharing off.
- Jest worktrees share a cache location, with separate entries per worktree. Defaults are
  `$XDG_CACHE_HOME/ptah-jest` (Linux, usually `~/.cache/ptah-jest`), `~/Library/Caches/ptah-jest`
  (macOS) and `%LOCALAPPDATA%\ptah-jest` (Windows). Override with `PTAH_JEST_CACHE_DIR`.
  Maintenance rotates above 5 GB of allocated files or seven days. It always keeps the newest
  generation and removes any other one once no live Jest run pins it and its direct successor is
  at least 15 minutes old. `npm run verify` warns below 10 GB free disk (`PTAH_VERIFY_MIN_FREE_DISK_GB`).
- Never run workspace-wide checks, and never `nx run-many` across projects you did not change.
- Never run `build`, `serve`, `dev`, `e2e` or `package` targets unless the user asks for it.
  Exception: agents must run mandatory visual checks for UI changes (see "Product focus: Electron
  first").
- Prefer one foreground run with a long timeout. Write its output to `.ptah/tmp/<name>.log` and
  filter the file (`tail`, `grep`). A filter on the live stream can hide a failure. Do not run
  the command again only to read its output.

### Two-level check

The Nx cache is per project. Each edit in a project makes its full test run a cache miss that
runs every suite, so do not run the full test target after each edit.

- Inner loop, after each batch of edits: `npm run verify -- --related -p A,B`. It runs only the
  tests related to the files changed since `main` (Jest `--changedSince`).
  `--related` accepts no other target. Run lint and typecheck as a second, separate command:
  `npm run verify -- -t lint,typecheck -p A,B`.
- Full gate: pull-request CI (`.github/workflows/ci.yml`). It runs `nx affected`
  for `lint`, `test`, `typecheck`, `typecheck-spec`, `build` and `validate-deps`. The renderer `build` compiles
  the Angular templates. Do not run a local full gate (`npm run verify -- -p A,B` or
  wider) before a push. Push, then read the PR checks with `gh pr checks <n>` and `gh run view
--log-failed`, and fix the failures that CI reports. Run a local full gate only when the
  user asks for it or when CI cannot run.
- Before a push, check the files that changed with the inner loop above, or the focused checks
  below, and no wider.
- Before a push, also run `npm run preflight` on the committed tree (fast CI guards and whole-tree
  guard specs, about 60 s). The pre-push hook then runs only the fast guards (about 10 s) and
  runs the whole-tree specs itself when no pass is recorded for that HEAD.
- CLI lanes do not run `npm run verify` or `nx`. Focused checks may opt in with `node scripts/verify.mjs --exec --light --task <name> -- <command>`.
- Run focused Jest with `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <1-4 spec/test files>`.
  Config alternatives are `jest.config.cjs` and `jest.config.cts`. Light Jest requires `--runInBand`.
- Check library source with `npx tsc --noEmit --project <project>/tsconfig.lib.json`.
- Check app source, including Electron, with `npx tsc --noEmit --project <project>/tsconfig.app.json`.
- Check specs separately with `npx tsc --noEmit --project <project>/tsconfig.spec.json`. All tsc commands also accept `-p`.
  Jest transpiles backend/frontend specs without type checking. Backend, shared and Electron projects require the spec check locally and have `typecheck-spec` in CI.
- Run focused lint with `npx eslint <1-8 source files>`.
- Name existing files only. Do not use directories, traversal, globs, shell syntax, watch or extra options.
- Jest and tsc configs must be in project subdirectories. Root configs (including `./`) and nonmatching commands stay heavy.
- Avoid plain tsc on solution-only `tsconfig.json`. The coordinator runs the inner loop, pushes and reads CI. Repeat these rules in lane briefs.
- A pull request is ready for review only when its CI checks pass. Report a failed, pending or
  unavailable CI check. Do not report it as a pass.
- Do not start a check of a project while a lane edits files of that project.

## Product focus: Electron first

The Electron desktop app (`apps/ptah-electron`) is the priority host. These rules apply to the
main agent, every subagent and every CLI lane. Repeat them in any task prompt you hand to a lane.

- Plan, build and verify features for Electron first.
- Keep the Electron renderer in `apps/ptah-extension-webview`; its name does not make it a VS Code host.
- Run visual reviews and screenshots in Electron only.
- Mandatory visual checks for UI changes: for every task that changes renderer templates, styles,
  or components that render, run a visual check before you report the PR as ready. Do it without
  asking the user. The coordinator or a visual-review subagent runs the check; CLI lanes do not
  build. Build and run only the scenarios for the changed surface under the verify lock:
  `node scripts/verify.mjs --exec --task <name> -- <command>`. Never run the full e2e suite.
  Capture both themes. Put curated before-and-after images in a PR comment. PNGs under
  `.ptah/specs/**` stay git-ignored; do not force-add them. `serve`, `dev`, `package` and the
  full e2e suite still need the user's request.
- When a change touches a shared lib, run scoped checks for the affected Electron and renderer projects.
- Keep provider CLI lanes and the benchmark's `platform-cli` and `cli-engine` libraries working.

## Git: start every task in its own worktree

- Start a new task in this order, before you write any file for it:
  1. Update local `main` first: in the main checkout run `git fetch origin` and
     `git merge --ff-only origin/main`. A worktree or child session made from a stale `main`
     misses merged work. `ptah_session_start` and `ptah_git_worktree_add` branch from local
     `main`; to be safe, also pass `baseRef: origin/main` to `ptah_session_start`.
  2. Create the worktree on a new branch from `main`. Prefer `ptah_git_worktree_add`, which
     links the worktree to the chat session. Otherwise run
     `git worktree add -b <type>/<short-name> .claude-worktrees/<short-name> main`.
     `.claude-worktrees/` is git-ignored. Keep `<type>` to the commit type (`fix`, `feat`, ...).

     After creating a worktree, link its `node_modules` directory to the primary checkout's `node_modules`. Use a directory junction on Windows and a directory symlink on other platforms. Verify the target before using the worktree.

     Then run `npx husky` in the worktree. `.husky/_` is git-ignored, so a new worktree does not
     have it, and Git then runs no hooks and gives no message. Make sure that `.husky/_/pre-commit`
     exists before the first commit.

  3. Create the task in that worktree. Use only `ptah_task_create { worktreePath }`,
     the task board, or the `tasks:create` RPC. If none is available, report the failure
     and stop. Do not create the task folder or `task.md` manually.
- Never create task files (`.ptah/specs/**`) or task changes in the main checkout.
- Make every edit, check and commit of the task inside that worktree. The main checkout stays
  on `main` with no task changes in it. Give the worktree path to each subagent and as the
  `workingDirectory` of each CLI lane for that task.
- Pure questions, read-only investigation and status commands need no worktree.
- Recovery only, not a normal step: if task changes already exist in the main checkout, move
  them before more work starts. Create the worktree, copy the changed files, confirm they are
  identical (`cmp`), and only then revert them in the main checkout.
- Cleanup is a standing rule. Never ask the user about it. Once the task PR is merged, its
  reviews are done, and `ptah_task_close_out` has run, the coordinating session removes the task
  worktree, deletes the local branch and deletes the merged remote branch, in this order. The
  session that merged the PR does it (the parent, if a child session delivered the PR), with the
  main checkout as its working directory.
  1. In the main checkout run `git fetch --prune origin` and `git merge --ff-only origin/main`
     first: the learning step waits until the task folder is in the main checkout. Then read
     `ptah_task_close_out_status { runId }` until the `learning` outcome is `succeeded`
     or `skipped`. While `memory` or `learning` is `running`, wait: the host ignores a start for
     a run that is still active, although it answers `accepted`. If neither is `running` and
     `learning` is `failed`, `blocked` or `pending` after the fast-forward, call
     `ptah_task_close_out` once (with `branch` and `prNumber` if the task has no session link),
     then read the status again once neither `memory` nor `learning` is `running`. Wait at most 30 minutes in total. If `learning` is then still not `succeeded`
     or `skipped`, skip the whole cleanup and report its state and `reason`, and the `memory`
     state. The status does not show the attempt count, so do not infer from it that retries
     are used up. Removal while the learning step runs can delete files that it reads.
  2. Skip the whole cleanup and report it if the worktree has uncommitted changes or a live
     session other than the one doing the cleanup, if the task PR is still open, or if another
     PR from the same branch, or one that targets it as its base, is open.
  3. `git worktree remove` also deletes git-ignored files. Run
     `git status --ignored --untracked-files=all --porcelain` in the worktree (without
     `--untracked-files=all` an ignored directory shows as one entry) and list the ignored
     files that are not build output or the `node_modules` link. Move anything worth keeping
     (evidence, screenshots, transcripts, `.ptah/tmp` reports, `HANDOFF.md`) to
     `.ptah/tmp/archive/<yyyymmdd>/<worktree>/` in the main checkout (git-ignored).
     If you cannot decide or cannot move it, skip the worktree and report it.
  4. Follow the `node_modules` paragraph after this list, then run
     `git worktree remove .claude-worktrees/<short-name>`.
  5. In the main checkout run `git fetch --prune origin` again.
     Delete only the task's own merged branch: never `main` or a
     `release/*` branch, and for a program task never while a phase row is open. Record
     `git rev-parse origin/<branch>` as `<checked-sha>` first. Delete a branch only if
     `git merge-base --is-ancestor <branch> origin/main` and
     `git merge-base --is-ancestor <checked-sha> origin/main` both pass. If `origin/<branch>`
     is gone after the fetch, the remote branch is already deleted: run only the first check
     and skip the remote deletion. Delete the local branch with
     `git branch -d <branch>`. Delete the remote branch with
     `git push --force-with-lease=refs/heads/<branch>:<checked-sha> origin :refs/heads/<branch>`.
     The lease makes the deletion fail if the remote branch moved after the check. It is only for
     deletion: force pushes of content stay forbidden. If a check, `git branch -d` or the push
     fails, skip that deletion and report it. A remote branch that is already gone counts as done.
     This remote deletion does not need the front desk's "push <branch>" word from "Working
     under full load", but a hold in `.ptah/tmp/factory-state.md` still applies.

  Before removing a worktree, verify that its `node_modules` entry is the link to the primary checkout. Remove only the link. On Windows use a nonrecursive `rmdir` on the junction without `/s`. On other platforms use `unlink` on the symlink. Stop if the entry is a real directory or the link target cannot be verified. Once the link is gone, remove the worktree with Git. Verify that the primary checkout's `node_modules/.bin` still contains its entries. Never recursively delete through the link.

  The setting `taskCloseOut.autoRemoveMergedWorktreeAndBranch` is explicit opt-in authorization
  (default `false`) for the host close-out workflow. It removes only a clean task worktree whose
  branch is merged; otherwise cleanup reports `pending-user-approval`. The setting stays as it
  is. The cleanup rule above is the user's standing authorization for the coordinating session,
  so that session does not wait for the setting or for a reply from the user. A child session
  leaves cleanup to its parent, which does it after the child session has ended. Other agents
  and lanes never remove worktrees or branches.

## Git: complete the task through PR checks and review

- The default task workflow is worktree → implement → verify → review → commit → push →
  open a pull request → watch CI jobs and code reviews → address actionable findings.
  Do not finish a completed task with uncommitted changes or an unpublished branch.
- This is standing authorization to commit verified task changes, push the task branch,
  and open or update its pull request without a separate request for each step. It replaces
  older project preferences that require explicit follow-up approval for commits, pushes,
  or pull requests. Apply this authorization when a skill says the user handles Git or
  requires a separate commit/push request. Keep worker-lane ownership restrictions intact.
  A current user instruction to stop, keep work local, or defer delivery takes precedence.
  If a tool denies an action, stop that action and report the blocker.
- Only the coordinating agent commits, pushes, and manages the pull request. Delegate these
  actions explicitly if needed. Implementation lanes report their changes to that agent
  and must not push or open competing pull requests on their own.
- Inspect the worktree status and the complete task diff before each commit. Stage only
  task files by explicit path. Preserve unrelated changes. Follow `.commitlintrc.json` and
  the repository commit conventions. Do not bypass hooks or signing.
- Complete scoped verification before the initial push. Before the first push: two independent
  whole-diff reviews at the current HEAD, by two different reviewers. Fix confirmed defects, then
  re-review the fixes. If a check cannot run or a failure blocks delivery, report the exact
  blocker. Do not claim success, suppress failures, or publish unfinished work as ready for
  review.
- Open the pull request against `main`. Inspect every task commit, not only the latest.
  Keep the title under 70 characters. Include `## Summary` and `## Test plan`, with actual
  verification results and any checks that did not run. Reuse an existing task PR.
- After each push, watch the PR's CI jobs and code reviews with `gh`. Use a background
  watcher for long waits. Inspect failed job logs, review comments, unresolved threads, and the
  summary of each review bot. A bot can hold findings back locally (its summary counts them), so
  read those too, not only the threads.
  Address confirmed task-related defects, verify the fixes, create new commits, and push
  again. Explain why any disputed finding needs no change. Repeat for the new PR head.
- Do not treat a successful push as task completion. Report the PR URL, current head,
  CI results, and review state. If CI or reviews remain pending, explicitly report that
  state and keep the watch active while the session permits. Report failed, cancelled,
  timed-out, or unavailable checks and any blocker that needs the user's decision.
- Status belongs to the task, not to a pull request. A task with one pull request sets
  `in_review` when that PR opens. A task with more than one pull request has a phase table in
  its `context.md` from the planning step on, in this one form (the PR check reads only this
  form; see `references/task-tracking.md` of the orchestration skill):
  `| Phase | PR | State | Batches |`, a separator line, one row per line, not in a quote or a
  list (do not copy an example phase table into `context.md`; link to the skill). A phase table
  means `in_progress` until every row is `merged`, `cancelled` or
  `dropped`, whatever the number of PRs. A changed `task.md` that says `in_review` fails the PR
  check while a row is open or a phase table is not in that form. An installed app that contains
  the phase hold holds the task back in the reconcile scan and refuses it in
  `ptah_task_close_out` while a row is open or the table is unreadable; an older installed app
  does not, and the task board still reads a merged PR as the end of the task. So follow this
  procedure in every case: the program task has no PR branch of its own, and the user
  removes its session link before any PR from a linked branch merges (the skill's
  `references/task-tracking.md` says why); each PR is delivered by its own child task
  (`parent:` the program task), which links to the program table and does not copy it; a commit
  subject or PR title cites the child task ID, never the program ID (the board reads a cited ID
  in an implementation subject or PR title as the end of that task); the session that merges a
  PR marks its row `merged` in the next change to the program task. After
  the last phase PR merges, a small bookkeeping docs PR (subject `docs(task-specs): ...`, not a
  phase row) marks the last row and sets the program task to `in_review`. After that PR merges,
  update local `main` and call `ptah_task_close_out { taskId, workspaceRoot, branch, prNumber }`
  with its branch (merge evidence) and number (cross-check), and check the run with
  `ptah_task_close_out_status { runId }`. After review and merge,
  the host shows
  the task as `done` from the close-out store without rewriting the carrier, and starts close-out in the background: task memory curation, learning,
  and cleanup evaluation. Skill-trajectory harvest no longer runs on Stop. It runs as the
  close-out learning step, or explicitly through `skillSynthesis:harvestSpecs`.
  To start or retry close-out by hand for a task with a merged PR
  (status in_progress, in_review or done; without a session link, in_review or done, and pass
  `branch` as merge evidence, `prNumber` as a cross-check), call
  `ptah_task_close_out { taskId, workspaceRoot, branch?, prNumber? }` and read it with
  `ptah_task_close_out_status { runId }`. The manual cleanup hook
  `ptah_task_cleanup_completed { runId, taskId, workspaceRoot }` retries the cleanup steps; it
  returns `pending-user-approval` unless the opt-in setting above allows removal. In that case
  the coordinating session does the cleanup itself under the cleanup rule in "Git: start every
  task in its own worktree".
- This is also standing authorization for the coordinating session of a worktree to merge
  its task pull request with a merge commit on its exact head
  (`gh pr merge <n> --merge --admin --match-head-commit <sha>`; `--admin` stays in the command
  by the user's choice for the exact-head merge; it does not replace or waive any merge condition
  below, and the `main` ruleset bullet below says how approvals work). All of these must be true
  for that `<sha>`:
  - Every check run and every workflow job on `<sha>` ended and passed, in all workflows
    (CI, privacy, task carrier, Semgrep, e2e, GitGuardian and the others). Only the cases
    under "CI results that do not block" are exceptions. A cancelled job is not a pass. A
    job that its workflow skips by its own `if` or path condition is not a failure.
  - The CI workflow ran for `<sha>`. If `paths-ignore` stops CI for a docs-only head, the
    other checks must pass, and the review must confirm that the diff changes only ignored
    paths.
  - The two independent whole-diff reviews (by two different reviewers) covered the change up to
    `<sha>`, and the fixes were re-reviewed. A later commit needs a re-review of its own diff.
  - The findings of the review bots (PtahCode Review, CodeRabbit) for `<sha>` are read: the
    inline threads, the summary comment, and any finding that the bot holds back locally (its
    summary counts them). If a held-back finding cannot be read, report that before the merge.
    A review bot run that ended in failure does not block. A review bot run that is still
    running blocks for at most 30 minutes after CI for `<sha>` ends. This bot rule does not
    apply to GitGuardian or to any other check run.
  - No confirmed defect is open.
    Follow a merge order that the user or a program task set. A child session started with
    `ptah_session_start` does not use this authorization: it reports to its parent that the
    pull request is ready, and the parent merges.
- The `main` ruleset requires zero approving reviews (`required_approving_review_count` is 0;
  checked in the ruleset "main"). This stays so until the user says otherwise. No session
  changes the ruleset, and no session asks the user about approvals. If a merge is blocked by a
  missing approval, report the blocker and do not change the ruleset. The release ruleset is not
  changed by this rule.
- It does not permit force pushes of content or history rewrites. It permits branch deletion
  and worktree removal only under the cleanup rule in "Git: start every task in its own
  worktree". A public release or a store submission, such as a merge to `release/electron`,
  needs the explicit approval of the user every time. Never bypass a permission denial through
  another tool or agent.

### CI results that do not block

- A job of a run for the current head SHA that was not started ("The job was not acquired by
  Runner") is not a failure. For a pull request run of the CI workflow,
  `.github/workflows/rerun-unacquired.yml` starts its failed jobs again when the run ends: do
  not do that by hand. Use `gh run rerun <id> --failed` only when such a job is still left
  after that workflow finished (it can retry only once, and it skips other workflows and fork
  pull requests). Never start a run of an older head again: the CI concurrency group then
  cancels the run of the current head. A run cancelled by a newer push needs nothing.
- A test fails only by a timeout or a timing assertion, and the pull request changes neither
  its project nor a project that it depends on. This is a known slow test. Start the job
  again once. If it fails again, examine it as a real defect. Record each such test as a
  follow-up to make it independent of runner speed.
- GitGuardian: an incident does not block only if the user marked it as a false positive or a
  test value, or if the agent checked each flagged value in every commit of the pull request
  and each one is an invented test value in a spec file. Any other incident, and any doubt,
  stops the merge and goes to the user. A secret that a later commit removes stays in history.

### Questions to the user

- The coordinating session of each worktree decides normal workflow steps without a
  question: corrections, reviews, commits, pushes, new CI attempts, and merges under the rule
  above. No coordinating session asks the user to repeat these authorizations. Lanes and
  subagents keep their limits: they never merge, and they commit or push only when the
  coordinator delegates that step to them explicitly.
- Ask the user for a public release or store submission, a destructive action (a force
  push or a history rewrite; post-merge cleanup under the cleanup rule is not one), a real secret, a cost in money, an action outside the repository that other people
  see, a security or privacy trade-off, or a change of the agreed scope. Put all open
  questions in one message. Do not ask a question again while it is still open.

## Sessions: one coordinator per worktree

- One session coordinates a worktree. Only that session writes lane briefs, starts lanes, runs
  the gate, commits and pushes there. It can delegate a commit or a push explicitly.
- A parent orchestrator that started a child session for a worktree does not start lanes or
  commit in that worktree while the child is live. It sends instructions to the child
  (`ptah_session_send`), or it stops the child first (`ptah_session_stop`).
- Before each commit, the coordinator reads `git log -3` and `git status`. A commit or a
  changed file from one of its own lanes or subagents, or from a session that it delegated the
  work to, is normal: continue. In any other case, make no commit and first agree with the
  other sessions which one coordinates. Ask the user only if no session answers.
- A child session reports to its parent at the end of each batch. If the report is not
  delivered, the child writes the same text to `status.md` in the task folder.
- A program (epic) task keeps the phase table of the status bullet in "Git: complete the task
  through PR checks and review" in its `context.md`; put each phase's task ID in the Phase cell. The
  session that merges a pull request marks its row `merged` in the next change to the program
  task; the row of an open PR says `in review`. A side task records the program in `relatesTo`.

## Working under full load

When a front desk session coordinates several sessions, these rules narrow the push authorization.

- State: `.ptah/tmp/factory-state.md` in the main checkout (git-ignored, front desk writes it)
  holds push order, holds, priority, disk alarm and temporary rules. Every session, subagent and
  lane reads it at start, before each push and before each heavy check.
- Precedence: the user's words, then the newer of a front desk message and that file.
- Push only on an explicit "push <branch>" from the front desk to your session. A condition
  ("push when it is green") is not that word: report that it is met and wait.
- While you wait, do not poll or sit idle: review your diff, write PR text, read CI logs, plan.
  Watch CI with one background watcher, every 3 minutes or more.
- At most one heavy check per session, lanes included. With your own `TMPDIR`, set
  `PTAH_VERIFY_LOCK_DIR` to the shared lock folder.
- Never cancel a run on `main` or on another branch.
- Below the disk alarm, start no heavy check and tell the front desk. Remove only build output
  in your own worktrees.
- Hand off at the budget banner, after a milestone, never during a commit or push. Quote each
  pending order exactly. Report SHAs and states at each milestone.

## CLI lanes: always spawn them in yolo

- Every `ptah_agent_spawn` call passes `permission: 'yolo'`. A lane runs unattended, so any
  other mode stops it at a permission prompt that nobody answers, and the lane burns its
  budget waiting or times out. This holds for every CLI, every role and every task kind,
  including a read-only review lane: a reviewer still runs focused checks.
- `ask` is refused outright while the calling session runs full auto, so a lane spawned
  without an explicit mode can fail to start at all. Always state the mode.
- The lane brief carries the guard rails instead of the permission prompt: name the write
  set, forbid `git commit`, `git push` and pull-request commands for worker lanes, and keep
  the focused-check rules of "STRICT: Verification commands" in the brief.
- A child session (`ptah_session_start`) is not a lane. It keeps the permission mode of its
  own tab.

## Git: commit in the foreground, push in the background

- Run `git commit` in the foreground. Never run it in the background: lint-staged hides
  unstaged changes during the hook and restores them afterwards, so a file edited while the
  hook runs can be committed or lost (see the TASK_2026_224 comment in `.husky/pre-commit`).
  The pre-commit hook is lint-staged only, so it is fast.
- Run `git push` (chained with `gh pr create` when a PR is due) as one background command
  (the Bash tool's `run_in_background`) and continue with other work; act on the result when
  it completes. The pre-push hook runs the preflight (which includes di-lint) and the Electron
  `validate-deps` build gate on every push. A failed gate needs a fix commit on top, then push again. The hook takes the
  same verify lock as `npm run verify`, so a push can wait in the queue behind another check.

## Repo-local fleet rules

- The commitlint scope enum and other enforced commit rules live in `.commitlintrc.json`.
  Read that config before committing. Keep the subject at most 72 characters and every body
  line at most 100 characters; wrap body text at 72. `security` and `git` are not scopes.
- A multi-scope subject with commas is allowed, e.g. `fix(agent-sdk,chat): ...`.
- To test only the changed projects, run `npm run verify -- -t test -p A,B` and confirm that
  the output header says "Running target test for N projects" with N equal to the number
  requested. Never use positional `nx test A B` because those names become Jest path filters.

<!-- ptah:analysis:begin -->

Workspace analysis (read a file only when the task needs it):

- `.ptah/analysis/ptahcode/01-project-profile.md`
- `.ptah/analysis/ptahcode/02-architecture-assessment.md`
- `.ptah/analysis/ptahcode/03-quality-audit.md`
- `.ptah/analysis/ptahcode/04-elevation-plan.md`

<!-- ptah:analysis:end -->
