# Implementation plan · TASK_2026_2531_ca19

## Boundaries and evidence

Paths below use these roots. Line numbers refer to the current checkout. New symbols and files are proposals.

| Key | Root |
| --- | --- |
| C | `libs/backend/review-contracts/src/lib/` |
| G | `libs/backend/review-github/src/lib/` |
| R | `libs/backend/review-core/src/lib/` |
| P | `libs/backend/persistence-sqlite/src/lib/migrations/` |
| U | `libs/frontend/review-runs-ui/src/lib/components/` |
| E | `apps/ptah-electron/src/` |

Electron owns timing. Review core owns eligibility and enqueue decisions. The GitHub adapter owns credentials and HTTP. SQLite owns idempotency. Keep comment text out of review inputs. R `stages/context-stage.runner.ts:133` currently supplies empty comments. R `lanes/prompts/prompt-fence.ts:12,22` still accepts comments. Keep that field empty. Pass only repository, PR number and head SHA as the review target. Keep receipt IDs and decisions in persistence metadata. Never put comment bodies in a lane, prompt, log or SQLite.

## Contracts and opt-in

- Extend C `review-run.schema.ts:101` and R `review-queue.service.ts:14–16` with `mention`. Derive the public queue trigger from the run type. Keep the internal storage type at R `persistence/review-repository.interface.ts:30` unchanged.
- Add `mentionReviewsEnabled: z.boolean().optional()` to C `review-config.schema.ts:86–115`. Require literal true. This global operator switch defaults off. It limits surprise API traffic, model spend and GitHub writes. Repository content cannot opt in. Keep existing settings objects valid.
- R `persistence/review-settings.store.ts:63–88,90–121` saves validated JSON and mirrors repositories in one transaction. Compare the previous and next sets of enabled repositories with global opt-in. Use normalized IDs. On every entry (global enable, enabled repo added, repo re-enabled), set `mention_enabled_at` to the next whole UTC second and delete that repo’s cursors. Use the floor inclusively against `created_at`. Preserve it on unrelated saves. Clear the floor and cursors on exit or removal. Keep receipts across all transitions. R `persistence/sqlite-review.repository.ts:144–156` tracks discovery separately.
- Place “Review on bot mention” beside U `review-settings-drawer.component.html:110–111` using the checkbox pattern at lines 175–184. Use the draft input and partial change output at `review-settings-drawer.component.ts:84,96`. Bind checked to `draft().mentionReviewsEnabled === true`. The UI and scanner both treat missing or non-true as off. Keep `libs/frontend/review-runs-ui/src/lib/review-runs.store.ts:62–71,509,524` defaults and save flow compatible.
- Checkbox help should say “Collaborators with write access or higher can request a review on eligible PRs with `@<botLogin> review`. The bot must read collaborator permissions. Use Metadata read for fine-grained tokens. For classic tokens use `repo` and add `read:org` for organizations.” See [GitHub collaborator access](https://docs.github.com/en/rest/collaborators/collaborators).

## GitHub boundary

Add an optional typed mention capability to `IGitHubReviewPort` in C `github-review.port.ts:57–70`. Export its types through the existing wildcard at `libs/backend/review-contracts/src/index.ts:7`. Implement the complete capability on G `github-review.adapter.ts`. Older hosts and test doubles can omit it. If absent, skip scans and log once when enabled. Pass an AbortSignal to every operation.

1. `getBotLogin` shares `ownLogin` at lines 326–328. Resolve GET `/user` with the review token once per repository scan. Discard the result after the scan. Fail closed on missing login or token. Avoid a hardcoded account or a long-lived login cache.
2. `listIssueCommentsSince(repo, number, since, page, signal)` uses GET `/repos/{owner}/{repo}/issues/{number}/comments`. Encode UTC since, page and per_page=100. Follow Link via `nextPage` at line 88. Validate positive safe IDs, nullable user, login, body, created_at and updated_at. Keep the own-only filter at lines 317–323 for G `github-review-publication.adapter.ts:181`. GitHub filters by [last update](https://docs.github.com/en/rest/issues/comments#list-issue-comments), so also check creation time locally.
3. `getCollaboratorPermission` uses GET `/repos/{owner}/{repo}/collaborators/{username}/permission`. Validate and encode the login. Use the effective permission field. [GitHub maps maintain to write](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user). Allow write, maintain and admin. Return a definitive denial for `none`, `read` or any other nonempty permission string. A 404 is also a definitive denial only on this endpoint for a real comment `user.login`. Never use `author_association`, role names or comment text to grant access. Preserve typed errors for unresolved outcomes. Missing tokens, missing or malformed permission data, network failures, 5xx, rate limits and bot permission errors cannot authorize or consume a command.
4. `addEyesReaction` uses [POST issue comment reaction](https://docs.github.com/en/rest/reactions/reactions#create-reaction-for-an-issue-comment) at `/repos/{owner}/{repo}/issues/comments/{id}/reactions` with JSON `{"content":"eyes"}`. Accept 200 or 201. The current helper hardcodes GET at lines 170–197. Share its token lookup, authorization checks, timeout, byte cap and sanitized errors. Explicitly disable transport retries for this POST.

## Scheduled flow and DI

1. E `services/review/review-sync-schedule.service.ts:114–122` reads settings in handle. Pass opt-in to runTick. The due check is at lines 136–138. Only a due, opted-in scheduled poll passes the optional scan signal to `pollAndRecord(repo, signal)`. The `ReviewSyncOrchestrator` Pick at lines 37–38 inherits the optional parameter. Keep the one-argument form when off. One argument always means discovery only. Preserve that call in R `review-orchestrator.service.ts:181` (startup), `:244` (pollEnabledRepositories) and `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:493` (Refresh). Preserve independent thread sync and status recovery at schedule lines 140–147.
2. In R `review-orchestrator.service.ts:118–135`, recheck settings. Give R `stages/discovery-stage.runner.ts:19–46` an optional collector for eligible PR numbers and SHAs, including skipped heads. Use a fresh map per retry. Keep the numeric return and poll accounting. Reuse the open pull pages from G `github-review.adapter.ts:244–245`. After recording success, await the scanner outside the discovery retry and failure handler. Catch scanner errors separately. Never repeat discovery because a reaction failed.
3. Register R `ReviewMentionScanner` in `libs/backend/review-core/src/di/registration.ts` beside queue and discovery (lines 41–57,77). Inject it into the orchestrator. Use the existing GitHub, environment, settings, clock, queue repository, policy and queue bindings. E `di/phase-2-libraries.ts:624,729` aliases the GitHub port and creates the schedule. E `activation/review-worker.activation.ts:16` resolves it. No new Electron token, RPC, listener or worker.
4. In new R `review-mention-scanner.service.ts`, require `mentionReviewsEnabled === true`. Process eligible PRs sequentially by ascending PR number under the deadline. Honor cancellation. G `github-review.error.ts:55–61` distinguishes rate limits from permission failures. Stop on rate limits, including rate-limited 403s, and honor Retry-After or reset. On a bot `403` classified as `permission` during collaborator lookup, leave the PR unresolved and stop further mention scans for this repo this tick. Log one sanitized operator status with repo, operation, 403 and “Bot token must read collaborator permissions”. Continue ordinary sync and other repositories.
5. For each PR read the activation floor and saved watermark. Query from one second before the watermark or initial floor. Capture scan start before page one. Never move the watermark beyond that start. Gather all pages before deciding. Overlap handles timestamps shared across polls. Deduplicate IDs across pages. Drop pre-activation comments and receipts. Do not retain bodies in SQLite. Abandon incomplete scans without advancing. Warn on repeated timeouts for large threads.
6. Split trimmed bodies on horizontal whitespace. Match one or two whole tokens case-insensitively against the literal authenticated handle and optional review. Classify self, missing users and noncommands as unmatched. Check only matching logins. Sort by creation time then ID. Receipt each definitive denial and continue to later candidates, including on the same PR. Keep unmatched comments unreceipted. On unresolved lookup do not enqueue or advance this PR. Persist already definitive denials under the same snapshot guards without moving the cursor. Retry unresolved work next due poll.
7. For authorized requests reload settings and use G `github-review.adapter.ts:260–261` to fetch the pull again. Resolve its current base config. Apply R `review-policy.service.ts:47–54` with the same inputs as discovery. Skip closed, draft, fork, untrusted or invalid targets. Consume definitive rejections. Defer a changed head or transient error without checkpointing. Never pass command text to a lane.

## Atomic acceptance and compatibility

P `0065_ptah_review.ts:48` restricts persisted triggers to automatic and manual. Preserve that CHECK and all historical rows. Append P `0102_review_mentions.ts` to `index.ts:642–646` after version 100. Recheck the next free number at integration.

- Add the activation column described above to review_repositories.
- Add review_mention_cursors keyed by (repo_id, pr_number) with watermark in UTC milliseconds. Use normalized repo IDs as in R `persistence/review-settings.store.ts:101–102`.
- Add review_mention_receipts keyed by (repo_id, pr_number, comment_id). Store disposition and nullable unique attempt_id referencing review_attempts with ON DELETE SET NULL. Only the winning receipt links to a run. Keep consumed IDs after attempt deletion. Index the attempt lookup via the unique constraint.

Extend R `review-queue.service.ts:50–53,70–89` with typed scan state reads and a mention decision method. Use a separate optional repository capability for existing fakes. Require it in the scanner. Validate heads and forward the clock. Return a discriminated result for accepted, consumed or stale. Route empty pages through the same checkpoint transaction.

In R `persistence/sqlite-review.repository.ts:174–180,229–249,267–296` extract the synchronous enqueue body for reuse. Acquire the write lock before reading decision state with `BEGIN IMMEDIATE` or the driver’s equivalent immediate transaction. The existing transaction at line 232 uses the default mode. Keep all HTTP outside the transaction.

1. Check the expected activation timestamp, enabled flag, current mode, previous watermark and active head. Reject stale snapshots. Remove already receipted IDs. Check all queued and running attempts for this PR, including delayed retries. The existing skip branch applies only to automatic attempts. Calling retry alone would miss this guard.
2. If idle, insert one manual-class attempt for the oldest fresh authorized ID. Use the normal generated ID, attempt numbering, queue slot and current dryRun. Link the winning receipt. Mark the remaining commands coalesced. If busy, mark all authorized commands busy. Never replace or cancel active work. Store denials separately.
3. Advance the watermark only after all pages are complete and every in-window comment is either receipted or classified unmatched. Commit the monotonic scan-start watermark, receipts and any attempt together. GitHub `since` uses `updated_at`. The one-second overlap resurfaces later edits to unmatched comments. An existing receipt always wins over an edit. On conflict or error roll back the entire decision and reread receipts on retry.
4. Return the linked attempt as mention. Notify the existing status coordinator only for a new attempt. Isolate post-commit failures. Recheck opt-in and R `review-policy.service.ts:57–66` before one best-effort reaction. Respect dry-run and both pauses. A failed or interrupted acknowledgement never reopens a receipt.

Use a left join on the unique attempt link in both R `persistence/sqlite-review.repository.ts:23,37,171,315,427–432` and `persistence/review-query.repository.ts:28,47–61,107`. Parse the nullable linked ID. Project mention in queue results, claims, list and detail. Keep raw attempt records and SQL retry rules on the stored trigger (lines 272,279,346–350 of the SQLite repository). Unlinked automatic maps to poll and unlinked manual to manual. This avoids rebuilding the attempt table.

## Presentation

U `review-runs-list.component.ts:62–63,105–108` already title-cases triggers for visible and accessible text. U `detail/review-run-header.component.ts:16` treats every non-poll trigger as Manual. Share one exhaustive typed text map for Poll, Manual and Mention. Use it in all three places. Keep existing layout and icons. No new run actions.

## Focused tests

The paths use the roots above. Add these cases to existing specs unless marked new.

- C `review-contracts.spec.ts` covers legacy settings, explicit on/off, all three triggers and unknown trigger rejection.
- G `github-review.adapter.spec.ts` covers token identity, pagination, escaped parameters, response validation, permission mapping, permission 404 for a known login, bot 403 versus rate-limited 403, 429 and malformed responses, cancellation, POST payload and both success codes. Keep the own-only regression at line 107.
- P `0102_review_mentions.spec.ts` (new) upgrades populated tables. Check old rows, unique keys, rollback, foreign keys and receipt retention.
- R `persistence/review-settings.store.spec.ts` checks global enable, enabled repo addition, disable, removal and re-enable with opt-in already on. Check the next-second boundary, cursor deletion, retained receipts and stable unrelated saves. Apply 101 after the base migration in both setups at lines 23 and 149.
- R `persistence/sqlite-review.repository.spec.ts` covers completed same-head retry, simultaneous decisions, busy and delayed attempts, stale head, failed transaction, restart, claim and poll after mention. R `persistence/review-query.repository.spec.ts` checks list and detail for linked and historical rows. Include 101 in each migration fixture (lines 18–22 and 16–20,133,195 respectively). Also update R `stages/lens-stage.runner.spec.ts:300` and `testing/dry-run-fixture.spec.ts:57` for the new join.
- R `review-queue.service.spec.ts` checks dry-run propagation and single status notification. R `review-mention-scanner.service.spec.ts` (new) checks missing or false settings, ascending PR order, both command forms, self, spoofing, quotes, missing login and absent capability. Assert no body reaches a lane, SQLite or logs.
- In the scanner spec test `none`, `read`, unknown permission and permission 404 separately. Each yields a denial receipt, no run for that ID and no stall for a later writer. Test write, maintain and admin. Test bot 403 stopping the repo, one sanitized status, unchanged cursor and continued sync elsewhere. Cover missing token, malformed payload, network failure, 5xx, rate-limit backoff, cancellation and incomplete pages. Check edited unmatched comments, ignored edits to receipts, overlap, closure, head changes, busy coalescing, publication gates and failed reactions.
- R `stages/discovery-stage.runner.spec.ts` checks every eligible page including skipped heads. R `review-orchestrator.service.spec.ts` checks retry isolation, successful poll accounting and no scan on startup, pollEnabledRepositories or one-argument Refresh calls.
- E `services/review/review-sync-schedule.service.spec.ts` covers disabled, due, early, aborted and failed scans. E `activation/review-worker.activation.spec.ts` checks worker registration and legacy calls.
- U `review-settings-drawer.component.spec.ts` checks the unchecked legacy default, token scope help, accessible toggle and emitted patch. U `review-runs-list.component.spec.ts` and `review-run-detail.component.spec.ts` check visible and accessible labels for all three triggers.

Run focused Jest by project with `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`. Run one check at a time. The coordinator should inspect the Electron drawer, list and header against their existing layouts and verify keyboard access.

## Proposed file-disjoint batches

Land and check batches sequentially in order 1 → 2 → 3. Each owns only its listed files. Batch 3 depends on batch 2’s queue types, decision method and migration. Do not start batch 3 work or checks while batch 2 owns the queue or SQLite repositories. See [batches.md](batches.md) for focused commands and completion criteria.

### 1. Contracts, GitHub and presentation

Nx projects are `@ptah-extension/review-contracts`, `@ptah-extension/review-github` and `@ptah-extension/review-runs-ui`.

- C `{review-run.schema,review-config.schema,github-review.port,review-contracts.spec}.ts`
- G `github-review.adapter.ts` and `github-review.adapter.spec.ts`
- U `review-trigger-label.ts` (new), `review-runs-list.component.ts`, `detail/review-run-header.component.ts`, `review-settings-drawer.component.{ts,html}` and `{review-settings-drawer,review-runs-list,review-run-detail}.component.spec.ts`

### 2. Persistence and queue

Nx projects are `@ptah-extension/persistence-sqlite` and `@ptah-extension/review-core`.

- P `index.ts`, `0102_review_mentions.ts` and `0102_review_mentions.spec.ts`
- R `review-queue.service.ts`, `review-queue.service.spec.ts`, `persistence/{review-settings.store,sqlite-review.repository,review-query.repository}.ts` and their three adjacent `.spec.ts` files
- R `stages/lens-stage.runner.spec.ts` and `testing/dry-run-fixture.spec.ts`

### 3. Scanner, discovery and Electron

Nx projects are `@ptah-extension/review-core` and `ptah-electron`.

- `libs/backend/review-core/src/di/registration.ts`
- R `{review-mention-scanner.service,review-orchestrator.service,stages/discovery-stage.runner}.ts` and their three adjacent `.spec.ts` files
- E `services/review/review-sync-schedule.service.ts`, `services/review/review-sync-schedule.service.spec.ts` and `activation/review-worker.activation.spec.ts`

Review findings applied: plan-review.md F1-F12
