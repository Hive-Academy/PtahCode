# Context

A pull request changed a shipped skill text and left `content-manifest.json` stale. `npm run preflight`
passed, but the workflow `content-manifest.yml` (job `check`) failed in CI, because preflight had no
guard for it. That workflow has its own path filter, so it is easy to miss locally.

## What changes

- `scripts/preflight.mjs`: a guard `content-manifest` with the four run lines of the workflow
  (`manifest:self-test`, `manifest:check`, the mirror gate self-test and `validate-skill-mirrors`).
  `manifest:check` takes about 0.1 s.
- `scripts/preflight.test.mjs`: the sync tests now also read `content-manifest.yml`, so a new line in
  that job fails before CI; one test checks the guard order (self-test first).

## Review fix: git-ignored files

A bot found that the two walks count git-ignored files (`.DS_Store`, `Thumbs.db`), so preflight
could fail on a commit that a clean CI checkout passes.

- `scripts/git-ignored.cjs`: one `git ls-files --others --ignored` call gives the ignored paths.
  Tracked files and new files that git does not ignore are still seen. Without git or outside a
  repository nothing is left out, as before.
- `scripts/generate-content-manifest.js` and `scripts/validate-skill-mirrors.mjs` skip ignored paths.
- `scripts/git-ignored.test.mjs` and two cases in `scripts/validate-skill-mirrors.test.mjs`: an
  ignored file is left out, a new unignored file is seen. The workflow and the guard run the new test.
- Second finding: the real `.gitignore` re-includes `.claude/skills/**` after the OS-file rules, so
  git does not ignore a `.DS_Store` there. The predicate also skips the two fixed names
  (`.DS_Store`, `Thumbs.db`) when the file is untracked; a tracked one stays visible. A test uses a
  copy of the real `.gitignore`.
- The content hash of `content-manifest.json` does not change.

## Checked

With a changed hash in `content-manifest.json`, `npm run preflight -- --only content-manifest` exits
with 1 and prints the stale-manifest message.
