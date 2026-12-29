# Release v2.1.5 readiness (PR 1969)

Worktree branch: `fix/release-2.1.5-readiness`. Audit date: 2026-12-22. Main at audit start: `0302c87b5d`.

## 1. PR 1969 state

- Head `main`, base `release/electron`, open, not draft, mergeable, merge state BLOCKED
  (review required). The head is `0302c87b5d`. The body still says `d4c8afc284`: it is stale.
- Checks on the head: `scan` pass, GitGuardian neutral, CodeRabbit skipped (non-default base),
  `PtahCode Review` status pending.
- Reviews: PtahCode review on `d4c8afc284` and `634707c3b0` with 0 verified findings. A later walkthrough
  on `48f67417e4` reports 4 verified findings (2 major, 2 minor). Two inline threads are open
  (finding d, finding e). Findings a, b and c are not posted as threads.
- Latest release: `electron-v2.1.4` (published 2026-12-19). No tag or release for 2.1.5.
- Past runs: dry run on main `d4c8afc284` failed only in the macOS leg (environment rule), Linux and Windows passed.
  The 2.1.4 push run failed once in `release` (tag and bump PR step), and a re-run of the failed job completed it.

## 2. What a merge of PR 1969 does (publish-electron.yml)

Trigger: a push to `release/electron`. A merge commit "Merge pull request #1969" is such a push.
The job `prepare` skips only commits whose message starts with `chore(release):`.

1. `prepare`: mode is `publish` (a push cannot resolve to dry-run). It reads the version in
   `apps/ptah-electron/package.json` (2.1.4), bumps `patch` to 2.1.5 in the runner only, and checks:
   integer X.Y.Z, major >= 1, each part <= 65535, strictly greater than every `electron-v*` tag.
   It fails if tag `electron-v2.1.5` already exists. Nothing is pushed here.
2. `build` matrix (`fail-fast: false`), three legs in parallel, each patches the version locally:
   - Windows: runs the persistence tests, builds `win-unpacked`, verifies native modules, packs an
     UNSIGNED Store package (`*-store.appx`), uploads artifact `ptah-msstore-2.1.5`. No Windows file goes to GitHub.
   - macOS: runs in environment `mac-release`. Its branch policy allows only `release/electron`.
     It has no required reviewer now (the workflow comment says a reviewer must approve; the live rule list shows
     only the branch policy). Five signing secrets exist in the environment. All five set: sign with
     Developer ID, notarize, verify with `codesign`, `spctl`, `stapler`. None set: unsigned. Some set: the leg fails.
     Timeout 80 minutes.
   - Linux: unsigned AppImage and deb.
   - A failed leg fails `build`. `release` needs all of `build`, so it is skipped and nothing is published.
     "Re-run failed jobs" re-runs the leg and then `release` and `store`.
3. `release` (publish only): pushes tag `electron-v2.1.5` (reuses a tag at the same commit), creates branch
   `chore/bump-electron-v2.1.5` from main and a bump PR to main, creates a draft GitHub Release with a Windows notice,
   uploads every `.dmg`, `.zip`, `.AppImage`, `.deb`, `latest*.yml` with up to 4 tries and `--clobber`, then publishes
   the release (`--draft=false`). The updater feed `latest*.yml` becomes live at that moment.
4. `store` (publish only, push default `commit`): needs `release`. All four `MSSTORE_*` variables and the secret
   exist, so it runs. It uploads the package to the Store draft, marks any legacy package for delete, commits the
   submission for certification and polls. A Store failure does not undo the release.
5. After the run: merge the bump PR in main by hand.

Steps a user cannot undo:

- Public tag `electron-v2.1.5` and the published GitHub Release. Auto-update clients of macOS and Linux read `latest*.yml`
  at once. A release can be edited or deleted, but a client may already have the update.
- The Microsoft Store submission commit (certification starts). It is not cancelled by the workflow.
- The signed and notarized macOS build (Apple record).
- The database migration on each user machine after the update (see section 4).
- The bump PR and branch can be closed (reversible).

Dry run (`workflow_dispatch` with `dry-run=true`): `release` and `store` have `if release_mode == 'publish'`, the tag,
bump PR and Release live inside `release`, and builds use `--publish never`. From the ref `main` the macOS leg
cannot start (environment branch policy), so a dry run on main can never prove macOS.

## 3. Findings a to e against main `0302c87b5d`

See `findings.md` in this folder.

## 4. Migrations

See `migration-check.md` in this folder.
