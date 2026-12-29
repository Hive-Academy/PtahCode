# Research: @PtahCode mention as a PR review trigger

Question: can a user mention @PtahCode in a PR comment to request a review?

## Verdict

**does not exist.** Runs start only from Poll (`automatic`) or Manual (`review:rerun` / `review:retryHead`). No comment, mention, webhook, label, or requested-reviewer trigger.

## 1. Trigger kinds that exist

Public contract allows only two values:

- `libs/backend/review-contracts/src/lib/review-run.schema.ts:101` — `trigger: z.enum(['poll', 'manual'])`
- `libs/backend/review-core/src/lib/review-queue.service.ts:16` — `trigger: 'poll' | 'manual'`
- SQLite stores `automatic` | `manual`: `libs/backend/persistence-sqlite/src/lib/migrations/0065_ptah_review.ts:48`
- Query maps `automatic` → `poll`: `libs/backend/review-core/src/lib/persistence/review-query.repository.ts:107`
- UI labels: Poll / Manual — `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.ts:63`, `review-run-header.component.ts:16`

Searched `libs/backend/review-contracts`, `libs/backend/review-core`, `libs/backend/review-github`, `apps/ptah-electron` for `'webhook'`, `'comment'`, `'mention'`, `issue_comment`, `requested_reviewers`, `@PtahCode`, `"/review"`: **0 hits** as trigger kinds. `mention` in review-core is publication sanitizing of model text (`review-publication.service.spec.ts:147`, `walkthrough-text.ts:12`), not a trigger.

How each existing kind is produced:

| Kind | Source | Evidence |
| --- | --- | --- |
| Poll | cron tick → `pollAndRecord` → discovery enqueue | `review-sync-schedule.service.ts:132-138`; `review-orchestrator.service.ts:118-127`; `discovery-stage.runner.ts:24,40`; `review-queue.service.ts:71-73` (`enqueueDiscovered`) |
| Poll (UI Refresh) | `review:refresh` calls the same `pollAndRecord` | `review-rpc.handlers.ts:488-493` |
| Manual | UI Rerun / retryHead → `queue.retry` → `enqueueManual` | `review-rpc.handlers.ts:264-312,463-481`; `review-queue.service.ts:84-87`; `sqlite-review.repository.ts:178` |

No other enqueue path.

## 2. What the poller reads

**Open PRs only.** `DiscoveryStageRunner.run` pages `listOpenPulls` (`discovery-stage.runner.ts:19-46`). Adapter: `GET /repos/{owner}/{repo}/pulls?state=open` (`github-review.adapter.ts:244-245`). Parsed pull fields: number, title, body, head/base sha, state, draft, author (`github-review.adapter.ts:15-24`, `mapPull` 143-150). No `labels`, no `requested_reviewers`.

**Comments are not a trigger.** Port method is `listOwnIssueComments` (`github-review.port.ts:66-70`). Adapter lists `/issues/{n}/comments` then **filters to the bot login** (`github-review.adapter.ts:317-323`, `ownLogin` 326-328). Sole production caller: walkthrough upsert (`github-review-publication.adapter.ts:181`). Discovery never calls it. Context prompt sets `comments: ''` (`context-stage.runner.ts:133`).

**Review threads, not issue comments.** `syncThreads` lists the bot's own review threads to sync finding resolution (`review-orchestrator.service.ts:145-163`). Same cron tick as poll (`review-sync-schedule.service.ts:140-142`).

**No webhook receiver.** 0 hits for `webhook` in review-contracts, review-core, review-github, and `apps/ptah-electron`. Desktop host polls; `pollMinutes` 1–1440 (`review-config.schema.ts:108`).

**No command parsing.** 0 hits for `@PtahCode` or `"/review"` in those review trees.

**Eligibility today** is PR-author allowlist, not commenter write: `review-policy.service.ts:47-53` (`maintainerLogins`, open, not draft, not fork). No collaborator-permission API (`collaborators` 0 hits in review-github). No reactions API (`reactions` 0 hits).

## 3. Capability answer

A GitHub user who comments `@PtahCode review` (or `/review`) does **not** start a run. The next poll still only discovers open PRs whose **author** is on `maintainerLogins`. Mentioning the bot has no effect unless a human later uses Refresh/Rerun in the desktop UI, or the PR head/eligibility changes and poll enqueues it.

## 4. Design sketch (fits existing poll; no public webhook)

**Extend:** `ReviewSyncScheduleService.runTick` after `pollAndRecord` (`review-sync-schedule.service.ts:132-142`), same `pollMinutes` gate. Do not add an HTTP listener.

**GitHub API (primary):** per open eligible PR, `GET /repos/{owner}/{repo}/issues/{n}/comments?since={cursor}&per_page=100`. Persist `since` (ISO) or last comment id per `(repo, pr)`. Match `@<botLogin>` (from existing `ownLogin` / `review:verifyBot`) plus optional `/review`. Requested-reviewer polling (`requested_reviewers` contains bot) is a weaker alternative: it is not a comment mention and needs a different UX.

**Dedup + permission:**

- Ignore comments whose `user.login` equals bot login.
- Accept only collaborator permission `write` | `maintain` | `admin` via `GET /repos/{owner}/{repo}/collaborators/{username}/permission`. Keep existing PR gates (enabled repo, open, not draft, not fork, author allowlist) unless product later widens them.
- Dedup on comment id; skip if a queued/running attempt already exists for that head (reuse `enqueue` skip rules, `sqlite-review.repository.ts:267-272`).
- Ack: `POST .../issues/comments/{id}/reactions` body `{ "content": "eyes" }` after accept (best-effort).
- Rate limit: at most one mention-triggered enqueue per PR per poll window; ignore further matching comments until the attempt ends.

**Enqueue:** new trigger `mention` (or reuse `manual` so poll skip treats it like a user retry). Prefer `mention` so the UI can show it. Enqueue like `queue.retry` / `enqueueManual` so a same-head poll does not skip it (`sqlite-review.repository.ts:272`).

**Files:**

- `github-review.port.ts` + `github-review.adapter.ts`: list comments with `since`, permission, reaction
- new `review-core` mention scanner; call from orchestrator or schedule tick
- `review-run.schema.ts`, queue types, sqlite CHECK + migration, query map
- `review-runs-list` / header trigger label
- specs for parser, permission, dedup, bot-own ignore

**Size: M** (port + poll hook + persistence + UI label). S only if mention reuses `manual` and skips a new trigger enum.
