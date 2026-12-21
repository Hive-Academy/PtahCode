# Final checkpoint review

Verdict: APPROVED

Review family: codex; implementer family: claude

Reviewed `git show HEAD` at `2e5cb4aec0` and `git diff main...HEAD -- libs`. No new defect found. Paths are relative to `libs/backend/cli-agent-runtime/src/lib/`.

## 1. Closed — R2 finding 1 (previous severity serious)

**Location** — `cli-agents/agent-output-journal.service.ts:197–209,216–232,298–349` and `cli-agents/agent-output-journal.service.spec.ts:274–288`.

**Trigger** — Turn B’s tick fails after turn A queues a sequence-bounded removal for the same lane.

**Effect** — B marks itself dirty and retries without further output, whether A’s delete succeeds or fails. The removal extends only `chains`. A newer write or discard replaces `latest` and suppresses the older retry.

**Release order** — `previous.then(operation, operation)` schedules the operation asynchronously. The caller sets `latest` synchronously. The returned promise adopts the async operation’s result, so its release handlers cannot run until after the operation’s catch checks identity at line 324. Both maps release on fulfillment and rejection by identity. Older completions cannot clear newer entries. No new entries remain after the queue settles. The existing `seqs` map retains one number per successfully written lane for the journal’s lifetime (lines 132, 303–314).

**Smallest fix** — None.

## Remaining diff and verification

Parentless output skips dirty marking and exit discards leftovers. Kept adoption marks only live lanes (`wiring/agent-events.ts:332–340,398–403,457–467`). Startup queues stale deletes together and keeps valid checkpoints at or inside the seven-day cutoff without a count limit (`cli-agents/agent-output-journal.service.ts:265–283`).

Focused Jest passed both changed suites, 79 of 79 tests, including both older-turn removal cases and failed ticks followed by exit or discard. Release order and map cleanup were checked by source inspection.
