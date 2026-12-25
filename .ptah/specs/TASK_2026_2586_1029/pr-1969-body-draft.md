## Summary

Publishes main at `<FINAL_MAIN_SHA>` as Electron v2.1.5. Merge with "Create a merge commit".

A push to `release/electron` starts a PUBLIC publish. It cannot be dry-run. It does these steps, in order:

1. `prepare` bumps `2.1.4` to `2.1.5` in the runner and refuses an existing or lower tag.
2. Three builds run: Windows (unsigned Store package, artifact only), macOS (environment `mac-release`, Developer ID
   sign and notarize), Linux. If one build fails, nothing is published.
3. `release` pushes tag `electron-v2.1.5`, opens the bump PR to main, and publishes the GitHub Release (macOS and Linux
   files and the `latest*.yml` update feed).
4. `store` submits the Windows package to Microsoft Store certification (default `commit` on a push).

Steps 3 and 4 cannot be undone. After the run, merge the bump PR `chore/bump-electron-v2.1.5`.

Database: schema moves from 102 to 104 (0103 adds nullable columns, 0104 adds tables). 2.1.4 refuses the upgraded
database, so this release is one way. See the release notes.

Includes (since `electron-v2.1.4`): `<LIST OF MERGED PRs>`.
Release notes: `<LINK OR TEXT FROM release-notes-draft.md>`.

## Test plan

- CI on `<FINAL_MAIN_SHA>`: `<RESULT, run link>`.
- Publish dry run on main (`dry-run=true`): `<RESULT>`. Prepare (2.1.5, guard), Linux and Windows are covered. The macOS
  leg cannot start on `main` because `mac-release` allows only `release/electron`; macOS is first proven by the real
  run. The 2.1.4 run passed the macOS sign, `spctl` and `stapler` checks with the same secrets.
- Migration: spec `release-2.1.5-upgrade.spec.ts` migrates a populated 2.1.4 schema to 104 and checks that a 2.1.4
  build refuses the upgraded file: `<RESULT>`.
- Open review findings: `<STATE of findings a to e>`.
- Not checked: Microsoft Store state of 2.1.4 (Partner Center), a packaged macOS run before the push.
