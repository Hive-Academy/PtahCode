# Task: ci(store): pin Store submission ID instead of product-scoped msstore calls

**Status:** in_review
**Type:** DEVOPS
**Branch:** ci/store-submission-id
**Issue:** #1678 (follow-up to #1677)

## Goal

Replace the `msstore` CLI calls in the `store` job of
`.github/workflows/publish-electron.yml` with direct Microsoft Store
Submission API REST calls. Resolve the submission ID once, then pin every
GET, PUT, commit and status call to it.

## Acceptance criteria

- The submission ID is read once (after the draft is created) and every
  later Store API call addresses that exact submission.
- All existing safety gates are preserved: appx min-version gate,
  extension-mismatch/legacy-package handling, fail-closed verification
  before commit, store-submission input modes (commit / no-commit / skip)
  and the "refuse unless publishing" guard.
- REST calls live in a small testable script with a Jest spec using a
  mocked fetch; the workflow stays readable.
- No secret or token is printed or logged.
- YAML parses; script tests pass; scoped lint/typecheck passes.
