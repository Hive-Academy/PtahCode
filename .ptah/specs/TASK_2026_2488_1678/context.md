# Context

## Issue #1678

Follow-up to #1677 (PR #1677, merged as `fix/msstore-auto-submission`).

The Store leg of `publish-electron.yml` drives the submission through
`msstore` commands (`submission get`, `submission update`, `publish`,
`submission poll`). They are scoped by product ID, not by a pinned
submission ID. The workflow validates the draft with one read, and each
later CLI call resolves "the pending submission for this product" again on
its own. If another draft is created, or the draft is changed in Partner
Center during the job, a later call could act on a different submission
than the one that was validated.

The risk is low (releases run one at a time, nobody edits the draft by hand
during a run), but the fix is to use the Submission API directly: read the
submission ID once, then pin every GET, PUT, commit and status call to it,
using the Azure AD credentials the job already has.

## Relevant repository state

- `.github/workflows/publish-electron.yml` - the `store` job (msstore CLI).
- `signingSecrets`: repository variables `MSSTORE_TENANT_ID`,
  `MSSTORE_CLIENT_ID`, `MSSTORE_SELLER_ID`, `MSSTORE_PRODUCT_ID` and secret
  `MSSTORE_CLIENT_SECRET`.
- `scripts/` has no Nx project; its own Jest config (`scripts/jest.config.ts`,
  `npm run test:scripts`) covers `**/*.spec.ts` there.
- `.commitlintrc.json` scope enum includes `ci`.

## Microsoft Store Submission API

Docs: https://learn.microsoft.com/windows/uwp/monetize/manage-app-submissions

- Token: Azure AD client credentials, scope
  `https://manage.devcenter.microsoft.com/.default`.
- Application resource (`GET /v1.0/my/applications/{productId}`) exposes
  `pendingApplicationSubmission.id` and `lastPublishedApplicationSubmission.id`.
- Submission-scoped calls:
  - `GET|PUT /applications/{productId}/submissions/{submissionId}`
  - `POST  /applications/{productId}/submissions/{submissionId}/commit`
  - `GET   /applications/{productId}/submissions/{submissionId}/status`
  - `DELETE /applications/{productId}/submissions/{submissionId}`
- `POST /applications/{productId}/submissions?isMinimalResponse=true` creates a
  draft from the last published submission.
- Packages upload as a ZIP to the submission's `fileUploadUrl` (Azure blob SAS,
  `x-ms-blob-type: BlockBlob`); the ZIP holds the package file at its root and
  the submission's `applicationPackages` must list it.

## Behavior of the replaced msstore flow (from msstore-cli source)

- `publish` deletes an existing pending submission when a published
  submission exists, then creates a fresh draft.
- It marks an existing same-extension package `PendingDelete` (or removes a
  `PendingUpload` one), adds the new package as `PendingUpload`, PUTs the
  submission and uploads the ZIP.
- `--noCommit` stops after the upload.
- The workflow then reads the draft, handles legacy packages, and commits.
