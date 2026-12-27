# Go or no-go checklist for Electron v2.1.5

Run it on the final main SHA. The user decides the merge; no agent merges PR 1969. Mark each line with the
evidence (run link or command result). One unchecked "must" line means NO-GO.

## 0. Decisions that only the user takes (state each as "accepted" or "stop")

1. **The push submits to Microsoft Store certification by itself.** A push has no inputs, so `store-submission` is
   `commit`. After `release` succeeds, `store` (needs `prepare`, `build`, `release`; runs when `release_mode ==
'publish'`) uploads the package and starts certification. All four `MSSTORE_*` variables and the secret exist
   (checked 2026-12-22), so it will run. Certification cannot be stopped by the workflow.
   - Can the user publish without the Store submission? Not with the merge of PR 1969: a merge is a push and the
     default is `commit`. The input `store-submission=skip` (or `no-commit`) exists only on a manual
     `workflow_dispatch`, and a manual dispatch must run on the ref `release/electron` (the `mac-release` environment
     allows only that ref), which does not hold the 2.1.5 code before the merge. Ways to avoid the submission, none of
     which changes the workflow: (a) before the merge, remove one of the `MSSTORE_*` variables or the secret in the
     repository settings (the `store` job then prints a notice and skips; the package stays in artifact
     `ptah-msstore-2.1.5` for 30 days for a manual upload). This is a settings change, so only the user does it, and
     the user adds the value again later. (b) accept the submission and cancel it in Partner Center. (c) wait for a
     later change that adds an input to a push. Without one of these, assume the submission happens.
2. **The public auto-update feed goes live at once.** The step `Create GitHub Release` uploads `latest*.yml` and
   publishes the release (`gh release edit --draft=false`). macOS and Linux clients that check for updates can fetch
   2.1.5 from then on. Editing or deleting the release later does not recall an update that a client already took.
3. **macOS cannot be proven before the real publish.** A dry run on `main` cannot start the macOS leg (the environment
   allows only `release/electron`), and a push to `release/electron` is the real publish. Checked against the job
   conditions: `release` has `needs: [prepare, build]` and `if: release_mode == 'publish'`, and `build` has
   `fail-fast: false`. A failed macOS leg makes the job `build` fail, so `release` is skipped (its implicit `success()`
   is false), and `store` (needs `release`) is skipped too. Result: no tag, no GitHub Release, no Store submission and no
   bump PR. Windows and Linux artifacts stay as run artifacts (30 days). The user can fix the cause and use "Re-run
   failed jobs" (the macOS leg again, then `release` and `store`). The 2.1.4 run is the only evidence: its macOS leg
   passed signing, `spctl` and `stapler` checks with the same five secrets.
4. **One way upgrade.** A user who goes back to 2.1.4 cannot open the database (persistence off, data intact). The
   2.1.4 text says to remove `~/.ptah/state`, which would delete data: the release notes warn against it, and main now
   has a corrected text for later builds.
5. **The scope.** The release is planned without PR 1974 (open Critical finding, "do not merge" by the user). The user
   confirms the final list of PRs.

## A. Scope and SHA (must)

- [ ] The user named the final list of PRs and told the final main SHA: `<SHA>`.
- [ ] Head of PR 1969 equals `<SHA>` (`gh pr view 1969 --json headRefOid`). A new push to main after this means
      repeat this list.
- [ ] Body of PR 1969 replaced from `pr-1969-body-draft.md` (only after the last PR merged), with the same SHA.
- [ ] Release notes final and include every merged PR (`release-notes-draft.md`).

## B. CI on the SHA (must)

- [ ] `ci.yml` on `<SHA>`: lint, test, typecheck, build, validate-deps all green (not pending, not skipped).
- [ ] Status `PtahCode Review` on `<SHA>` is not pending, or the user accepts its state.
- [ ] No check on the SHA is red or cancelled. Report any `neutral` or `skipped` check by name.

## C. Review findings (must)

- [ ] a, b: fixed by this PR once merged to main (`fix/release-2.1.5-readiness`).
- [ ] c: the user accepts "by design", or a follow-up task exists.
- [ ] d: fixed in PR 1984 (latent gap: no emitter of turn-ended events for those adapters yet).
- [ ] e: the user accepts "not a regression".
- [ ] Open review threads of PR 1969 are answered or resolved.

## D. Migration (must)

- [ ] `release-2.1.5-upgrade.spec.ts` and the 0102 to 0104 specs pass on `<SHA>`.
- [ ] No migration other than 0103 and 0104 exists in main (`ls migrations | tail`); a later PR that adds 0105 needs
      a new check.
- [ ] The user accepts one-way upgrade (2.1.4 refuses the database) and the release notes say it.

## E. Publish dry run

- [ ] Only the existing mode: `gh workflow run publish-electron.yml --ref main -f dry-run=true -f bump=patch`.
      It cannot publish: `release` and `store` need `release_mode == 'publish'`, and the builds use
      `--publish never`. The user must say "go" for it (it costs Windows and macOS runner minutes).
- [ ] Expected result: `prepare` pass (version 2.1.5, guard pass), Windows pass, Linux pass.
      macOS FAILS on `main` by environment rule. That failure is expected and does not prove macOS.
- [ ] If the dry run is not run, say so in the PR body (not "passed").

## F. macOS state (must)

- [ ] Environment `mac-release` exists, branch policy = `release/electron` only, five secrets present
      (checked 2026-12-22: all five names exist).
- [ ] The workflow comment says a reviewer approves the macOS leg; the live rule list shows none. Decide: add a
      required reviewer, or confirm that no approval will be waited for.
- [ ] Certificate and API key not expired (only the user can check at Apple). The 2.1.4 run passed
      `codesign`, `spctl` and `stapler` with these secrets.
- [ ] The macOS leg has never run before the real push: a failure there stops the release (nothing published) and can be
      re-run from the Actions page ("Re-run failed jobs").

## G. Windows Store state (must)

- [ ] Variables `MSSTORE_TENANT_ID`, `MSSTORE_CLIENT_ID`, `MSSTORE_SELLER_ID`, `MSSTORE_PRODUCT_ID` and secret
      `MSSTORE_CLIENT_SECRET` exist (checked 2026-12-22: all exist). The client secret has not expired (user check).
- [ ] The 2.1.4 Store submission is finished or cancelled in Partner Center. The 2.1.4 workflow run finished with
      `store` skipped, so its Store state is unknown to this audit. A submission in progress can block a new one.
- [ ] Decide `commit` (default on a push, submits for certification) or do the Store step by hand.

## H. Release job code risk

- [ ] The re-run-safe release step (`7cd83d2e5a`) came after the failed 2.1.4 attempts and has not run in a real
      publish. The first publish exercises it. After the run, check: tag at the SHA, public release with 6 assets
      (macOS, Linux, `latest*.yml`), bump PR open.
- [ ] Rollback if the release is wrong: edit or delete the GitHub Release by hand; the tag is public and clients may
      have the update. The Store submission is cancelled only in Partner Center.

## I. Only the user does these

- Merge PR 1969 (merge commit) and so start the publish.
- Merge the bump PR `chore/bump-electron-v2.1.5` after the run.
- Approve any environment prompt, create no manual tag or release.
