# Go or no-go checklist for Electron v2.1.5

Run it on the final main SHA. The user decides the merge; no agent merges PR 1969. Mark each line with the
evidence (run link or command result). One unchecked "must" line means NO-GO.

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
- [ ] d: fixed after 1974, fixed inside 1974, or the user accepts it for 2.1.5 (effect: early turn-complete signal
      for Codex and provider-session child sessions).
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
