# Code review · TASK_2026_2531_ca19

Independent code-logic and security review of the uncommitted mention-trigger diff in
`feat/review-mention-trigger`, including untracked `0101_review_mentions.ts`,
`0101_review_mentions.spec.ts`, `review-mention-scanner.service.ts`,
`review-mention-scanner.service.spec.ts`, and `review-trigger-label.ts`.

Spec sources: `task-description.md`, `implementation-plan.md`, `plan-review.md` (F1–F12),
`batch-1-report.md`, `batch-2-report.md`, `batch-3-report.md`.

## Verdict

**APPROVED WITH CHANGES**

Trust gates, permission mapping, receipt idempotency, activation floors, and the mention
projection are in place. One Major lifecycle defect remains: the 30-second scan deadline
and parent abort abandon the in-flight repository scan.

## Findings

1. **Major — Deadline and abort abandon the in-flight mention scan.**
   - **Location:** `libs/backend/review-core/src/lib/review-mention-scanner.service.ts:83-121`
   - **Evidence:** `scan()` starts a 30 s deadline, then
     `await Promise.race([this.scanRepository(repo, heads, signal), cancelled])`.
     When the parent tick signal or the deadline abort fires, `cancelled` resolves and
     `scan()` returns. `scanRepository` is still running. Production GitHub calls honor
     the combined abort signal (`github-review.adapter.ts:192-218`) and then reject.
     That rejection has no waiter, so Electron records an `unhandledRejection`
     (`apps/ptah-electron/src/activation/main-process-error-guard.ts:73-76`). The
     abandoned scan can also keep issuing GitHub or SQLite work after `pollAndRecord`
     has already continued to thread sync or the next repository
     (`review-sync-schedule.service.ts:137-150`). The deadline test hangs
     `listIssueCommentsSince` without rejecting on abort
     (`review-mention-scanner.service.spec.ts:636-660`), so it never observes the
     production abort rejection.
   - **Impact:** A due opted-in tick that hits the 30 s window, or a cancelled tick,
     can log an unhandled rejection and leave mention work running after the scanner
     reports completion. AC2 and AC10 require the scan to stop under the deadline and
     on abort.
   - **Fix:** Await `scanRepository` until it settles. Keep the deadline by aborting
     the combined signal, and make every wait honor that signal, including GitHub
     calls. In `scan()` catch, treat `signal.aborted` as a clean stop. If a race is
     kept for a hung port call, attach a rejection handler to the abandoned
     `scanRepository` promise and do not return until that handler has observed
     settlement. Extend the abort/deadline test so the in-flight GitHub mock rejects
     when its signal aborts, and assert that no unhandled rejection occurs.

## Checked with no additional defect

These items were traced in the current diff. They are recorded so the coordinator can
see F1–F12 coverage. They are not findings.

### Security and trust

- Command match is a whole trimmed body of `@<botLogin>` or `@<botLogin> review`,
  case-insensitive, spaces or tabs only (`review-mention-scanner.service.ts:33-47`).
  Self-comments, missing authors, partial names, quotes, code, extra prose, newlines,
  and slash commands stay unmatched (`review-mention-scanner.service.spec.ts:234-276`).
- Authorization uses `GET .../collaborators/{login}/permission` and the effective
  `permission` field. `write`, `maintain`, and `admin` allow. `none`, `read`, any other
  non-blank string, and a 404 for a real login deny
  (`github-review.adapter.ts:372-384`). `author_association` is unused.
- Bot `403` on that lookup becomes `CollaboratorPermissionUnavailable`, leaves the PR
  unresolved, stops the repository for the tick, and logs one sanitized status
  (`review-mention-scanner.service.ts:98-103`, `367-384`). Rate-limited `403` stays
  `rate-limit` (`github-review.error.ts:55-61`).
- Missing token, malformed permission payloads, network errors, and 5xx stay
  unresolved. Queue payloads carry repo, PR, SHA, and numeric receipt metadata only
  (`review-mention-scanner.service.spec.ts:259-275`). Context still sets
  `comments: ''` (`context-stage.runner.ts:133`). Receipts store no comment body
  (`0101_review_mentions.ts:11-18`).
- The review token is read from secret storage and sent as `Authorization: Bearer`.
  Logs use fixed messages. Reaction POST is a single attempt
  (`github-review.adapter.ts:186`, `387-394`).

### Correctness

- Activation floor is the next whole UTC second. Entry drops that repository’s
  cursors and keeps receipts (`review-settings.store.ts:129-149`). The floor is
  inclusive against `created_at` (`review-mention-scanner.service.ts:341-342`).
- GitHub `since` is one second before the watermark or floor
  (`review-mention-scanner.service.ts:192-194`). Scan start is captured before page
  one. The complete decision stores that scan start as the watermark
  (`sqlite-review.repository.ts:286-289`).
- Receipts are keyed by repository, PR, and comment ID. A receipt wins over a later
  edit. Unmatched in-window comments stay unreceipted and can qualify after an edit
  (`review-mention-scanner.service.ts:307-365`, `sqlite-review.repository.ts:258-273`).
- Mention decisions take `BEGIN IMMEDIATE`, re-read snapshot state under that lock,
  and roll back on error (`sqlite-review.repository.ts:205-216`). HTTP stays outside
  the transaction. Busy queued, running, and delayed attempts consume commands
  without a second attempt (`sqlite-review.repository.ts:275-279`).
- Migration `0101` adds a nullable `mention_enabled_at`, cursor and receipt tables,
  and leaves the `0065` trigger CHECK as `automatic|manual`
  (`0101_review_mentions.ts:1-19`, `0065_ptah_review.ts:48`,
  `migrations/index.ts:647-651`). Mention attempts persist as `manual`. List, detail,
  claim, and queue projection join the unique receipt link
  (`sqlite-review.repository.ts:44-50`, `review-query.repository.ts:56-59`, `108`).
  Historical poll and manual rows stay unlinked.

### Lifecycle

- Only a due opted-in Electron tick passes the scan signal
  (`review-sync-schedule.service.ts:126`, `143-145`). Startup, `pollEnabledRepositories`,
  and Refresh keep the one-argument `pollAndRecord` call
  (`review-orchestrator.service.ts:198`, `261`; `review-rpc.handlers.ts:493`).
- Discovery collects eligible heads, including skipped attempts
  (`discovery-stage.runner.ts:39-41`). The scanner runs only after successful
  discovery accounting, and scanner errors are isolated
  (`review-orchestrator.service.ts:140-150`).
- Rate-limit errors set an in-memory per-repository retry time
  (`review-mention-scanner.service.ts:105-114`). Incomplete pages leave the watermark
  unchanged.
- An eyes reaction runs only after `accepted`, and only when the attempt is live,
  the host publication guard allows the target, opt-in is still true, and
  publication policy allows it (`review-mention-scanner.service.ts:276-305`).
  Dry-run, pause, and opt-out skip the reaction. A failed reaction does not reopen
  the receipt.

### Contracts and UI

- Public trigger enum is `poll | manual | mention` (`review-run.schema.ts:101`).
  RPC list and detail reuse `ReviewRunSchema`. Renderer labels use the exhaustive
  `REVIEW_TRIGGER_LABEL` map in the list text, accessible row name, and detail
  header (`review-trigger-label.ts:3-7`, `review-runs-list.component.ts:64`, `107`,
  `review-run-header.component.ts:17`).
- `IGitHubReviewPort.mentions` and the queue mention methods are optional, so
  existing fakes still type-check (`github-review.port.ts:83-84`,
  `review-queue.service.ts:98`, `discovery-stage.runner.spec.ts:19-25`).
- The settings checkbox is wrapped in a label, described by the token-scope help,
  and checked only when `mentionReviewsEnabled === true`
  (`review-settings-drawer.component.html:60-75`). Missing setting stays unchecked
  (`review-settings-drawer.component.spec.ts:225-232`). Scanner and schedule also
  require literal `true`.

## Plan-review findings

| ID | Status |
| --- | --- |
| F1 permission 404 / denial receipts | Honored |
| F2 activation on add and re-enable | Honored |
| F3 denied receipts and unmatched watermark | Honored |
| F4 scan by PR number | Honored |
| F5 batch order | Implementation is present on this worktree |
| F6 bot 403 operator status and help text | Honored |
| F7 citation nits | Plan-only |
| F8 one-argument `pollAndRecord` | Honored |
| F9 receipts and reaction gate kept | Honored, except the deadline race in finding 1 |
| F10 missing setting is off; Mention labels | Honored |
| F11 `BEGIN IMMEDIATE` | Honored |
| F12 command text isolation | Honored |

## Focused checks run in this review

- `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-mention-scanner.service.spec.ts -t "stops on"` — 2 passed. The hanging mock does not reject on abort, so this pass does not clear finding 1.
- `ptah_get_diagnostics` on the scanner, SQLite repository, and GitHub adapter — 0 errors.

No `npm run verify`, Nx, build, serve, or e2e was run.
