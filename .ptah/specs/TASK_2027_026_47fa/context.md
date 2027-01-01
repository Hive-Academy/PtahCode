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

## Checked

With a changed hash in `content-manifest.json`, `npm run preflight -- --only content-manifest` exits
with 1 and prints the stale-manifest message.
