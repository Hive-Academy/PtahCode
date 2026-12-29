# TASK_2026_2531_ca19 · Request a PR review by mention

## Problem

A maintainer can ask for another review in GitHub, but PtahCode cannot act on the comment today. Discovery checks open pulls and queues eligible heads. A completed automatic run normally suppresses another poll run on that SHA. A human must use the desktop retry path.

Evidence comes from `libs/backend/` at this revision.

- `review-contracts/src/lib/review-run.schema.ts:101` accepts poll and manual.
- `review-core/src/lib/stages/discovery-stage.runner.ts:19–46` discovers pulls. `review-core/src/lib/persistence/sqlite-review.repository.ts:267–287` applies automatic skip rules.
- `review-github/src/lib/github-review.adapter.ts:317–328` filters issue comments to the token owner. `review-github/src/lib/github-review-publication.adapter.ts:181` uses that path for walkthroughs.
- `rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:308,477,493` calls retry for manual actions and polls for Refresh.

## User stories

- As a collaborator with write access, I can request another review of the current head from the PR conversation.
- As an operator, I can choose whether GitHub comments may spend review capacity. I can see why a run started.
- As a reviewer, I can tell when the bot accepted my command without adding another conversation reply.

## Acceptance criteria

1. Electron offers “Review on bot mention” in review settings. Only literal true enables the checkbox and scanner. Missing or false means off with no mention calls or reactions. Help names Metadata read for fine-grained tokens and `repo` plus `read:org` for organizations for classic tokens. On global enable, repository addition or re-enable, each newly active repository gets a fresh floor at the next whole UTC second. Drop its cursors and keep receipts. Ignore earlier creations even if edited later.
2. After successful discovery on a due scheduled poll, scan eligible open PRs in ascending PR number order under the deadline. Keep the enabled repository, valid settings and base config, non-draft, same-repository and maintainer-author checks. Refresh, startup and ordinary repository polling retain their current behavior. No second timer runs.
3. Accept a top-level PR conversation comment whose entire trimmed body is `@<botLogin>` or `@<botLogin> review`. Ignore case. Allow spaces or tabs between tokens. Use the authenticated GitHub login. Reject self-comments, missing identities, partial names, quotes, code, extra prose and slash commands. Only repository, PR number and head SHA identify the review target. Never copy command text into prompts, lanes, SQLite or logs.
4. Check the real `user.login` against GitHub repository permissions independently of PR authorship. Only write, maintain or admin qualifies. Record a denial receipt for none, read, any other valid permission string or a permission endpoint 404 for that login. Continue to later commands. Never authorize from `author_association` or comment text.
5. Recheck the pull and policy before enqueue. Skip a closed, merged or newly ineligible pull. Defer a changed SHA to fresh discovery. An idle eligible head gets a new attempt even after a completed review of that SHA. Preserve dry-run, pause, publication and concurrency rules.
6. Accept at most one new attempt per PR per scheduled scan. Consume further authorized requests in that scan. Consume requests observed while the PR has queued or running work without starting or deferring another run. A new comment after completion can request another review.
7. Use `BEGIN IMMEDIATE` or its equivalent to commit receipts, any attempt and the watermark together. Key receipts by repository, PR and comment ID. Replays, concurrency and restarts cannot duplicate work. A receipt wins over all later edits, including edits to denied commands. An unmatched in-window comment can qualify once after editing. Deletion never cancels work.
8. Send one best-effort eyes reaction to the winning comment after commit when live publication is allowed. Never react to skipped commands or in dry-run or paused mode. A failed reaction cannot undo or repeat work.
9. Show “Mention” in the runs list, accessible row name and detail header. Existing Poll and Manual runs still load and retain their labels.
10. Read every page. Advance the PR watermark only after each in-window comment has a receipt or is classified unmatched. Use last update time with a one-second overlap to catch edits. Incomplete reads, network errors, 5xx, rate limits, malformed responses and missing tokens leave unresolved work pending. Honor rate-limit backoff. Keep discovery, thread sync and other repositories independent.
11. A bot permission 403 on the collaborator lookup leaves the affected PR unresolved. Stop mention scans for that repository for this tick. Log one sanitized status explaining that the bot needs collaborator permission lookup access. Never log secrets or response bodies.

## Non-goals

Electron is the first host. No webhook server, new public endpoint, other host scheduler, inline review threads, review bodies, ordinary issues, labels, requested reviewers or arbitrary prompt text. Keep existing PR trust and publication policy. No cross-installation coordination.

## Risks and decisions

- Extra GitHub calls can exhaust rate limits. Opt in, reuse discovery, bound work and honor backoff. A tight deadline can repeatedly delay higher-numbered PRs.
- Spoofed mentions can spend model capacity. Require an exact command and server-verified identity and access.
- Duplicate delivery and crashes can repeat reviews. Commit the receipt with the attempt. A crash can lose the optional reaction.
- Closed PRs leave discovery. A comment made while closed may surface after reopening. Evaluate eligibility at processing time. A close after the final check remains possible.
- A poll can queue work before the scanner sees a request. The active run wins. Request another review with a fresh comment after completion.
- GitHub returns the latest visible body. A command edited away or deleted before polling can be missed. No edit history is reconstructed.
