# Lane briefs for T1, D1, B1 and M2

Start them only when PR 1, PR 1985 and PR 2000 are on main (decision 60). Use a new worktree and branch from `origin/main`. Check the real PR 1974 diff against each write set first.

Order: T1 and D1 together (separate write sets), then B1 and M2 together. S1, S2 and C1 wait for PR 1974 and have no brief here.

Lanes: codex for T1 and M2, antigravity for D1 and B1 (decision 57). Always `permission: 'yolo'`.

## Common text for each brief

> Work only in `<worktree>`. Read `.ptah/specs/TASK_2026_2589_2d61/implementation-plan.md`, section `<batch>`, and the findings it lists under **Read**. Read `decisions.md`; a later row overrides the plan. PR 1 changed several of these files after the plan was written: read the current code before you use a line number.
> Write only the files of the **Write** line of your batch, plus your report `batches/<batch>.md`. Another lane works in the other files.
> No git commit, push, stash, checkout or pull-request commands. No nx, `npm run verify`, build, serve, dev, e2e or package. No remote connection.
> Focused checks only, through `node scripts/verify.mjs --exec --task <batch> -- <command>`: jest with `--runInBand --coverage=false --runTestsByPath`, `tsc --noEmit` for the lib and spec configs, eslint on changed files, and the degradation audit (`tools/degradation-audit/check-degradation.ts`) with 0 new sites.
> Keep the composition dormant. Do not raise the advertised protocol version.
> The files are public: no home paths, machine names, host names, personal or account names.

## Extra text per batch

- **T1** (needs C0, M1): register `machines:chat` in all exhaustive registries in one change. The handler returns unavailable.
- **D1** (needs C0): optional tab target; unknown or malformed identity fails closed.
- **B1** (needs D1): a remote tab close never aborts a local session.
- **M2** (needs M1, T1, I2): also apply the follow-ups of rows 65 and 66 that fall in its write set (snapshot assembly items, duplicate sends across rebuilt adapters).

## Coordinator, after each pair

Edit freeze, then `typecheck-spec`, related tests, `lint` and `typecheck` for the changed projects, then an independent Claude review.
