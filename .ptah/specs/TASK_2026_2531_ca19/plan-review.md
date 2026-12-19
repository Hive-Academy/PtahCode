# Plan review · TASK_2026_2531_ca19

Independent document review of `task-description.md` and `implementation-plan.md` against the worktree checkout. Context: `context.md`, `research-report.md`.

## Verdict

**APPROVED WITH CHANGES**

The trigger gap, poll hook, and persistence citations are largely accurate, and migration `0101` is the next free number. The plan is not ready to implement until the Blocking and Major items below are written into the plan. The permission lookup treating every HTTP failure as unresolved, combined with “never advance past unresolved authorization,” can pin a PR cursor on a non-collaborator `@bot review` comment.

## Findings

1. **Blocking — Permission 404 / definitive denial must not stall the cursor.**
   The plan says `getCollaboratorPermission` treats malformed data and HTTP failures as unresolved, and that an unresolved lookup leaves the PR for retry without checkpointing (`implementation-plan.md` GitHub boundary item 3 and scanner step 6; AC10). GitHub documents `GET /repos/{owner}/{repo}/collaborators/{username}/permission` as returning `200` with `permission` in `admin|write|read|none` (`maintain` maps to `write`, `triage` to `read`) and `404 Resource not found`. A public commenter who is not a collaborator can post a body that is exactly `@<botLogin> review`. If that lookup 404s or returns `none`/`read` and the scanner treats it as unresolved, AC10 forbids advancing the watermark, so later write-collaborator mentions on that PR never run.
   **Required change:** Classify `permission` of `none`, `read`, or any value other than `write`/`maintain`/`admin` as a consumed denial. Classify a `404` on this endpoint, after the comment already supplied a real `user.login`, as a consumed denial (fail closed, no run). Keep network errors, `5xx`, rate limits, malformed bodies, missing token, and `403` permission-denied-for-the-bot as unresolved. Do not authorize from `author_association` or comment text. Add scanner tests for `none`, `read`, `404`, and bot `403`.

2. **Major — Activation window is incomplete for repos enabled or re-enabled later.**
   AC1 requires a fresh window for each enabled repository and ignoring comments created before that window, including during a disabled interval. The plan sets `mention_enabled_at` when the global switch first turns on, preserves it on unrelated saves, and clears it on disable or removal (`implementation-plan.md` Contracts). It does not say that a repository added or re-enabled while `mentionReviewsEnabled` is already true gets a new floor. Without that, historical comments on a newly enabled repo can qualify.
   **Required change:** On every transition of a repository into the enabled+opted-in set (global enable, repo add, repo re-enable), set `mention_enabled_at` to the next whole UTC second and drop that repo’s cursors. Keep receipts. Cover add and re-enable in `review-settings.store.spec.ts`.

3. **Major — Denied and unmatched comments need an explicit watermark rule.**
   Scanner step 6 consumes denied commands and leaves unmatched bodies eligible for a later edit. AC7 also allows an in-window comment edited into a valid command to qualify once. If the watermark advances past an unmatched in-window comment, GitHub `since` (last update, confirmed on the List issue comments docs) will surface a later edit, but only if the overlap query still returns it. If unmatched comments are left behind the watermark without relying on `updated_at`, an edit-into-command is missed. If denied comments are not receipted, they are re-checked every poll.
   **Required change:** Receipt definitive denials. Advance the watermark only after every in-window comment on that PR is either receipted or classified unmatched. Rely on `since` = last update plus the one-second overlap so an unmatched comment edited later reappears. State that a consumed receipt wins over a later edit.

4. **Major — LRU scan order has no persisted field.**
   Scanner step 4 visits least recently scanned eligible PRs first. The cursor table is specified only as `(repo_id, pr_number)` plus watermark (`implementation-plan.md` Atomic acceptance). Watermark is comment time, not scan time. After restart, LRU cannot be reconstructed.
   **Required change:** Either persist `last_scanned_at` on `review_mention_cursors`, or drop LRU and scan eligible PRs by number under the existing deadline. Prefer dropping LRU for size M.

5. **Major — Batches 2 and 3 are file-disjoint but not independently landable.**
   The plan lands batch 1 first and asks batches 2 and 3 to agree queue decision types. Batch 3’s scanner, orchestrator, and discovery changes compile against batch 2’s queue method, receipt tables, and migration `0101`. Parallel implementation is possible only after those types exist; landing order must be 1, then 2, then 3.
   **Required change:** Record that order. Keep the write sets file-disjoint. Do not start batch 3 checks while batch 2 still owns `review-queue.service.ts` / sqlite repositories.

6. **Major — Classic bot tokens need `repo` (and org read) for the permission endpoint; `403` must be operator-visible.**
   GitHub’s collaborators docs require the authenticated user to have write/maintain/admin to list collaborators, and classic PATs to use `repo` (and `read:org` on orgs) for that family of endpoints. Fine-grained tokens need Metadata read for the permission endpoint. The current review adapter only needs to list pulls and the bot’s own comments (`github-review.adapter.ts:244-245`, `317-328`). A token that can poll today may get `403` on permission lookup. The plan fail-closes, which is correct, but treating that `403` as a per-comment unresolved retry hides a permanent misconfiguration and burns rate limit.
   **Required change:** On bot `403`/`permission` from the permission endpoint, skip further mention scans for that repo this tick, log a sanitized status, and surface that mention reviews need a token that can read collaborator permission. Do not authorize. Document the extra scope in the settings checkbox help text.

7. **Minor — Several file:line citations are slightly off, though the surrounding code is the intended site.**
   - Schedule due check is `review-sync-schedule.service.ts:136-138`, not `114-122` (`114-122` is `handle()`).
   - Settings drawer `110-111` is the poll-interval input; the checkbox pattern to copy is `175-184`.
   - `IGitHubReviewPort` starts at `github-review.port.ts:57`, not `58-70`.
   - Publication walkthrough calls `listOwnIssueComments` at `github-review-publication.adapter.ts:181` (correct). The own-only regression assertion is `github-review.adapter.spec.ts:107` (correct).
   **Required change:** Correct those citations in the plan so implementers open the right lines.

8. **Minor — `pollAndRecord` already has three one-argument callers besides Refresh.**
   `review-sync-schedule.service.ts:138`, `review-rpc.handlers.ts:493`, `review-orchestrator.service.ts:181` and `244` all call `pollAndRecord(repo)`. Keeping the one-argument form as “no scan” is the right compatibility rule. `ReviewSyncOrchestrator` currently picks the one-argument method (`review-sync-schedule.service.ts:37-38`).
   **Required change:** State that startup, `pollEnabledRepositories`, and Refresh keep the one-argument call. Extend the schedule Pick only if the enabled due tick passes the scan signal.

9. **Minor — Size M is acceptable; cut LRU, not security or receipts.**
   The feature needs the opt-in switch, exact parser, permission check, receipts, cursor, mention projection, and Electron checkbox. LRU ordering, a separate scan-deadline policy essay, and per-scan permission caching are optional. Eyes reaction is in AC8 and GitHub returns `200` if the reaction exists and `201` if created, matching the plan.
   **Required change:** Drop LRU unless finding 4 adds `last_scanned_at`. Keep receipts, permission checks, and the reaction gate.

10. **Minor — UI default and exhaustive trigger map must treat a missing setting as off.**
    `OperatorSettingsSchema` is `.strict()` (`review-config.schema.ts:86-115`). An optional boolean keeps saved JSON valid. `defaultSettings` in `review-runs.store.ts:62-71` currently omits any mention flag. The list title-cases the trigger (`review-runs-list.component.ts:63`, `108`); the header maps every non-poll value to Manual (`review-run-header.component.ts:16`).
    **Required change:** UI and scanner treat missing or non-true as off. Batch 1’s typed map must include Mention in the list text, accessible row name, and detail header. Keep Poll and Manual labels for historical rows.

11. **Minor — New SQLite decision must actually take an immediate write lock.**
    Existing enqueue uses `db.transaction()` (`sqlite-review.repository.ts:232`), which is deferred in better-sqlite3. The plan correctly requires one immediate transaction and no HTTP inside it. Unique receipt keys make a deferred race fail closed, but two overlapping scanners could still abort work.
    **Required change:** Use `BEGIN IMMEDIATE` (or the equivalent immediate transaction) for the mention decision. Keep HTTP outside that transaction.

12. **Minor — Command text isolation is already true in context assembly; keep it that way.**
    Context currently sets `comments: ''` (`context-stage.runner.ts:133`). The prompt fence still has a comments field (`prompt-fence.ts:12`, `22`). The plan says never pass command text to a lane.
    **Required change:** Scanner and enqueue pass only repo, PR number, and head SHA. Do not copy comment bodies into prompt input, logs, or SQLite.

## Security, dedup, and compatibility notes

- Non-collaborators: exact command plus server permission check is the right gate, once finding 1 is fixed. Self-comments ignored via `GET /user` (`github-review.adapter.ts:326-328`) is correct. Fail closed on missing login or token.
- Edited comments: GitHub returns the latest body; `since` filters by last update. Local `created_at` vs activation floor is required. Consumed IDs must ignore later edits. Deletion must not cancel accepted work.
- In-flight runs: consuming mentions while queued or running, without a second attempt, matches AC6. `enqueue` skip rules apply only when `trigger === 'automatic'` (`sqlite-review.repository.ts:267-287`). `enqueueManual` (`178-179`) would insert another attempt and miss the busy guard; the plan is right to add a separate decision method.
- Closed/draft/fork: discovery already applies `review-policy.service.ts:47-54`. Rechecking `getPull` (`github-review.adapter.ts:260-261`) before enqueue is required. Closed PRs leave `listOpenPulls` (`244-245`); comments made while closed can appear after reopen, which the task already accepts.
- Rate limits: existing adapter maps `429` and remaining-zero `403` through `checkGitHubAuthorization` (`github-review.error.ts:55-60`). Scanner must stop on that error and honor `Retry-After` / reset.
- Persisted runs: CHECK remains `automatic|manual` (`0065_ptah_review.ts:48`). Storing mention attempts as `manual` and projecting `mention` through the receipt join preserves historical rows. Query mapping today is `automatic → poll`, else `manual` (`review-query.repository.ts:107`, `sqlite-review.repository.ts:171`). Internal `ReviewAttemptRecord.trigger` stays `automatic|manual` (`review-repository.interface.ts:30`). Public schema is `poll|manual` (`review-run.schema.ts:101`). Optional settings field is backward compatible with `.strict()`.
- Next migration: `index.ts` ends at version `100` / `0100_embedding_workspace_consent_marker` (`index.ts:642-646`). No `0101_*` file exists. `0101_review_mentions.ts` is correct, with the plan’s integration recheck.

## Scope and batches

Size M is justified. Do not add webhooks, slash commands, or a second timer. Batches are file-disjoint:

- Batch 1: contracts, GitHub adapter, runs UI.
- Batch 2: persistence-sqlite + review-core queue/settings/sqlite/query and the listed specs.
- Batch 3: review-core scanner/orchestrator/discovery/DI + Electron schedule.

They are not order-independent (finding 5). Nx names on line 2 of each `project.json` match the plan.

Cuts: LRU (finding 4/9). Keep optional GitHub capability so existing `IGitHubReviewPort` fakes still typecheck (`discovery-stage.runner.spec.ts:19-23`).

## Verified claims

Spot-checked against this checkout:

1. `libs/backend/review-contracts/src/lib/review-run.schema.ts:101` — `trigger: z.enum(['poll', 'manual'])`.
2. `libs/backend/review-core/src/lib/review-queue.service.ts:14-16` — queue attempt trigger is `'poll' | 'manual'`.
3. `libs/backend/review-core/src/lib/review-queue.service.ts:50-53,70-89` — `enqueueDiscovered` / `enqueueManual`; `retry` always notifies status.
4. `libs/backend/review-core/src/lib/persistence/review-repository.interface.ts:30` — stored trigger `'automatic' | 'manual'`.
5. `libs/backend/persistence-sqlite/src/lib/migrations/0065_ptah_review.ts:48` — `CHECK (trigger IN ('automatic', 'manual'))`.
6. `libs/backend/persistence-sqlite/src/lib/migrations/index.ts:642-646` — last migration is version 100; next free is 101.
7. `libs/backend/review-github/src/lib/github-review.adapter.ts:88` — `nextPage` parses Link `rel="next"`.
8. `libs/backend/review-github/src/lib/github-review.adapter.ts:170-197` — `request` is GET-only, 15s timeout, byte cap.
9. `libs/backend/review-github/src/lib/github-review.adapter.ts:244-245` — `listOpenPulls` uses `state=open&per_page=100`.
10. `libs/backend/review-github/src/lib/github-review.adapter.ts:260-261` — `getPull`.
11. `libs/backend/review-github/src/lib/github-review.adapter.ts:317-328` — own-only issue comment filter and `ownLogin` via `GET /user`.
12. `libs/backend/review-github/src/lib/github-review-publication.adapter.ts:181` — walkthrough uses `listOwnIssueComments`.
13. `libs/backend/review-github/src/lib/github-review.adapter.spec.ts:107` — own-only regression.
14. `libs/backend/review-core/src/lib/stages/discovery-stage.runner.ts:19-46` — pages open pulls, eligibility, `queue.discover`, returns count.
15. `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:267-287` — automatic skip for active, terminal, completed, and backoff.
16. `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:144-156` — last poll tracking is separate from any mention cursor.
17. `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:171,315` — public trigger mapping; claim uses `queueAttempt`.
18. `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:346-350` — automatic failure retry rules key off stored `automatic`.
19. `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:427-432` — `getAttempt` returns stored trigger.
20. `libs/backend/review-core/src/lib/persistence/review-query.repository.ts:28,47-61,107` — row schema, SELECT, `automatic → poll`.
21. `libs/backend/review-core/src/lib/review-orchestrator.service.ts:118-135` — `pollAndRecord` discovery retry, `recordPoll`, failure path.
22. `libs/backend/review-core/src/lib/review-orchestrator.service.ts:179-181` — `startupPoll` calls `pollAndRecord`.
23. `apps/ptah-electron/src/services/review/review-sync-schedule.service.ts:132-147` — due poll, then thread sync, then status recovery.
24. `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:308,477,493` — manual retry and Refresh `pollAndRecord`.
25. `libs/backend/review-core/src/di/registration.ts:41-57,77` — queue repository/service and `DiscoveryStageRunner`.
26. `apps/ptah-electron/src/di/phase-2-libraries.ts:624,729` — GitHub port alias and schedule factory.
27. `apps/ptah-electron/src/activation/review-worker.activation.ts:16` — resolves the schedule.
28. `libs/backend/review-contracts/src/lib/review-config.schema.ts:86-115` — strict operator settings; `pollMinutes` at 108.
29. `libs/backend/review-contracts/src/index.ts:7` — wildcard export of `github-review.port`.
30. `libs/backend/review-core/src/lib/persistence/review-settings.store.ts:63-88,90-121,101-102` — validated JSON, one write transaction, normalized repo ids.
31. `libs/backend/review-core/src/lib/review-policy.service.ts:47-54,57-66` — eligibility and publication gates.
32. `libs/backend/review-core/src/lib/stages/context-stage.runner.ts:133` — `comments: ''`.
33. `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.ts:62-63,105-108` — trigger text and accessible row name.
34. `libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts:16` — non-poll renders as Manual.
35. `libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.ts:84,96` — draft input and partial change output.
36. `libs/frontend/review-runs-ui/src/lib/review-runs.store.ts:509,524` — draft patch and schema validate on save.
37. Spec fixture lines: settings store `23` and `149`; sqlite repo `18-22`; query repo `16-20`, `133`, `195`; lens stage `300`; dry-run fixture `57`.
38. Task evidence `review-run.schema.ts:101`, discovery `19-46`, sqlite skip `267-287`, adapter filter `317-328`, publication `181`, RPC `308,477,493`.

GitHub docs checked: list issue comments `since` is last update; permission `maintain` maps to `write`; create issue-comment reaction accepts `eyes` and returns `200` or `201`.
