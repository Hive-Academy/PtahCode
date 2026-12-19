# R2 — memory defects, evidence and the smallest fix for each

Read-only investigation. No memory row was changed or deleted. Every count comes from
`~/.ptah/state/ptah.sqlite` opened read-only on 2026-12-19, or from
`~/.config/Ptah/logs/Ptah Electron-*.log`.

Store size at the time of measurement: `memories` 2,856 rows, all created between
2026-12-10 and 2026-12-19. `observation_queue` 62,296 rows, 28,716 of them unprocessed.

The five findings are independent. Finding B is the largest loss of data. Finding C is the
largest loss of correctness. A and D are small and cheap. E is a prompt line.

---

## A — `source_message_ids` is `'[]'` on all 2,856 rows

**Answer: nobody writes it. Nothing is lost in transit.**

Evidence:

- `SELECT COUNT(*) ... FROM memories` gives 2,856 rows, `source_message_ids = '[]'` on
  2,856 and `NULL` on 0.
- The table has exactly one production writer: `memory.store.ts:684`
  (`writeInsertRow`), fed by `buildInsertRow`. Line 585 is
  `JSON.stringify(insert.sourceMessageIds ?? [])`, so an absent field becomes `'[]'`.
- Only two production call sites build that input, and neither sets the field:
  - `memory-curator.service.ts:851` `insertMemoryWithChunks({...})` — the real curation
    path — passes 13 fields and omits `sourceMessageIds` altogether.
  - `memory-writer.adapter.ts:160` `prepareSeedWrite` passes `sourceMessageIds: []`
    literally. Only 3 rows carry its seed prefix, so this path explains almost nothing.
- The contract one level up has no such field at all:
  `platform-core/src/interfaces/memory-writer.interface.ts:40-55` (`MemoryWriteRequest`)
  defines ten fields and no provenance field.

The ids exist and are reachable. `observation_queue` has an `id` primary key, and
`drainForSession` (`observation-queue.store.ts:168-175`) already selects `id` as the first
column of its projection, so the curator holds the id of every observation it read.

**Smallest fix.** Thread the ids that the drain already returns:

1. Carry the drained row ids into the draft set in `MemoryTriggerService.invokeCurate`.
2. Add `sourceMessageIds` to the `insertMemoryWithChunks` argument at
   `memory-curator.service.ts:851`.
3. No schema change, no migration, no backfill. Old rows keep `'[]'` and must be read as
   "provenance unknown", never as "no source".

**Proof test.** One real curated session: every row it creates has a non-empty
`source_message_ids`, and every id in it exists in `observation_queue` under the same
`session_id`.

---

## B — 28,716 unprocessed observations, and the number grows

**Answer: a saturated curator queue, plus a recovery path that never looks at the queue.
It is not by design.**

### Where the backlog sits

| day | captured | still unprocessed |
|---|---|---|
| 2026-12-12 | 9,045 | 6,329 |
| 2026-12-13 | 8,527 | 4,237 |
| 2026-12-14 | 19,901 | 6,852 |
| 2026-12-15 | 3,740 | 1,989 |
| 2026-12-16 | 7,148 | 2,202 |
| 2026-12-17 | 3,281 | 556 |
| 2026-12-18 | 4,112 | 240 |
| 2026-12-19 | 6,542 | 6,311 |

Two facts follow. The oldest days never cleared, so this is not a queue that drains late.
And the total moved from 27,647 to 28,716 during this investigation, so it grows.

The backlog is not caused by a filter on the row content. It is spread evenly across every
kind: `tool-use` 21,362 of 45,423, `file-read` 3,162 of 6,840, `user-prompt` 2,021 of
4,892, `assistant-turn` 1,722 of 4,256, `tool-failure` 459 of 895.

**19,301 of the 28,716 unprocessed rows (67%) belong to 73 sessions that produced no
memory at all.** The remaining 9,490 belong to 59 sessions that did produce memories. So
two thirds of the loss is whole sessions that were never curated once, not partial drains.
The eight largest of those 73 sessions hold 670 to 858 unprocessed rows each.

### Why the passes never ran

The host log gives the reason directly:

- 738 lines of `curation pass never dispatched; input left untouched for the next pass`,
  of which 729 carry `"reason":"curator-queue-wait-timeout"` at `"stage":"extract"`.
- 745 lines of `curation pass stalled; observations kept for the next pass`, of which 81
  carry the same reason.

So about 810 passes gave up waiting for a turn. The ceiling is
`CURATOR_QUEUE_WAIT_CEILING_MS = 180_000` (`curator-job-queue.ts:61`). The queue is
serial by design: `curator-job-queue.ts:23-40` records that lane `memory-curator` has one
call site and a per-lane ceiling of one, and that raising `maxConcurrentPerLane` is the
forbidden fix because the curator would starve skill synthesis.

### The actual defect

The deferral contract is written at `curator-job-queue.ts:56-59`: a timed-out waiter
"reports the same `stalled` outcome the concurrency gate does, so its observations are
left untouched and **the next drain curates them**".

There is no next drain for a session that has ended. Nothing in the system selects work by
`processed_at IS NULL`:

- The triggers (`post-tool-use`, `turn-complete`, `episode`, `user-cue`, `session-end`) all
  need live session activity.
- The boot scan, which is the only recovery path, selects by **transcript file mtime above
  a persisted watermark** (`boot-scan-runner.ts:197,229`), not by unprocessed rows. An
  ended session's file stops changing, so it sits below the watermark forever.
- `memory_boot_scan_failures` holds **0 rows**, which is consistent: a deferral is not a
  failure, so the ledger never learns about it.

The queue is therefore the only record of the lost work, and no component reads it as a
work list.

**Smallest fix.** Add one bounded recovery pass that selects by the queue itself:

1. A query for sessions with `processed_at IS NULL` rows and no live session, ordered
   oldest first.
2. Run it on the existing boot-scan schedule, under the existing per-boot curate budget,
   so it cannot starve the live triggers or the provider quota.
3. Mark a session's remaining rows processed only when its pass really dispatched. Keep
   the current rule that a deferral consumes nothing.

Do not raise `maxConcurrentPerLane` and do not shorten the 180 s ceiling. Both were
rejected before, and neither addresses an ended session.

**Proof test.** Seed one ended session with unprocessed rows, run the recovery pass, and
assert that its `processed_at` becomes non-null and that a deferred pass leaves it null.
On real data, assert that the count for 2026-12-12 falls.

---

## C — four contradictory rows on `pr-merge-authorization`

**Answer: three separate gaps. A merge is the model's choice, a merge appends instead of
replacing, and a worktree is a separate scope.**

The four rows, all `kind = 'preference'`, `type = 'decision'`, same subject:

| created | root | hits | note |
|---|---|---|---|
| 2026-12-12 23:20 | a `feat-command-center-…` worktree | 0 | different scope |
| 2026-12-14 00:01 | `/home/<user>/projects/PtahCode` | 3 | updated 2026-12-17, so it did receive an append |
| 2026-12-16 18:58 | `/home/<user>/projects/PtahCode` | 0 | |
| 2026-12-19 16:51 | `/home/<user>/projects/PtahCode` | 0 | |

### C1 — the merge decision belongs to the model, with no deterministic fallback

`memory-curator.service.ts:807` merges only when the resolver returned a `mergeTargetId`.
The resolve prompt (`curator-llm-adapter/resolve-prompt.ts`) ends with "Prefer
mergeTargetId when subjects match (case-insensitive). **If unsure, set null.**" So a model
that hesitates creates a new row, and that is the documented behavior.

Nothing enforces the identity at the write boundary, although the code calls it one:
`buildInsertRow` at `memory.store.ts:603-606` says "Subject equality is the curator's merge
identity". There is no unique index on `(subject, workspace_root)` — `pragma_index_list`
shows ten non-unique indexes and only the autoindex on `id`. One of them,
`idx_memories_ws_normalized_subject`, means the lookup is already cheap.

Scale: **95 subjects have more than one row under the same workspace root, covering 212
rows** (7.4% of the store).

The candidate list is not the cause. Tier 1 of `merge-candidate-collector.ts:177-187` is an
exact subject match, up to 5 rows per subject, so rows 2 to 4 were shown the earlier rows
and the model still declined.

### C2 — a merge appends, it never retracts

The merge branch calls `this.store.appendChunks(...)` (`memory-curator.service.ts:819`).
It adds the new text to the existing row. No code path marks an earlier claim superseded,
and no field records a contradiction. So the ideal outcome for these four rows — one row
whose old claim is replaced — is not reachable with today's code. Row 2 shows this: it was
appended to on 2026-12-17 and the later rows were still created separately.

### C3 — a worktree is a separate memory universe

The scope is the exact root string: `const scope = workspaceRoot ?? null`
(`merge-candidate-collector.ts:172`). CLAUDE.md requires one worktree per task, so every
task gets a fresh scope.

- **1,016 of 2,856 memories (36%) live under a `.claude-worktrees` root**, across 53
  distinct roots.
- 52 subjects appear under more than one root.
- Worktree rows are retrieved less: 244 of 1,016 have `hits > 0` (24.0%) against 618 of
  1,840 for the other roots (33.6%).

The first of the four rows could not have been merged for this reason alone.

**Smallest fix, in the order that pays.**

1. C1: after the resolver returns, if `mergeTargetId` is null and tier 1 held an exact
   subject match in the same scope, merge into the newest such row instead of inserting.
   The decision stays explainable, and the model keeps the right to pick a better target.
2. C2: give the append a supersede form. The cheapest honest version is a
   `superseded_by` column written when a merge replaces rather than extends, with
   retrieval preferring the live row. This needs the user's decision, because it changes
   what a memory means.
3. C3: normalize a worktree root to its main checkout for the merge scope and for
   retrieval. Treat this as its own task: it moves 36% of the store and needs a decision,
   not a quick patch.

**Proof test.** Two curate passes on the same subject in the same scope produce one row,
not two. A pass in a worktree finds the main-root row as a tier-1 candidate.

---

## D — a home path outside the project reached a memory

**Answer: no redaction stands between a session and a stored memory, and the function that
exists would not catch a path anyway.**

Evidence:

- `redactSecrets` (`memory-curator/src/lib/triggers/redact-secrets.ts`) matches
  credential-shaped text only: fourteen key names such as `api_key`, `token`, `password`
  and `private_key`. A filesystem path matches none of them.
- Its own docblock states the scope: it removes credential substrings "before it leaves the
  backend in a UI event (the `tool-failure` snippet)".
- It has exactly two production call sites, and neither is a write path:
  `curator-activity-log.ts:478,524` for an error detail, and
  `memory-trigger.service.ts:780` inside the `tool-failure` UI event. Memory `content` and
  `files_json` pass through no redaction at all.
- The extract prompt constrains `files` only with "only include paths the transcript itself
  names; do not invent paths" (`extract-prompt.ts:34`). It never says the path must be
  inside the workspace.
- Scale: **19 of 2,856 rows hold a `/home/` path in `content`, 17 of them outside any
  `projects/` directory**, and 19 hold one in `files_json`. The flagged row is id
  `01MA7MQN…`; its value stays out of this brief.

The repository has a `check-home-paths` CI job, so the rule already exists for files. It
was never applied to memories.

**Smallest fix.** One guard at the write boundary in `buildInsertRow`, beside the existing
`blankToNull` normalizations:

1. Drop any `files_json` entry that is not inside the workspace root, and rewrite an
   absolute in-workspace path to a repository-relative one.
2. Replace a home-directory prefix in `content` with `~`.
3. Add the same rule as a sentence in the extract prompt so the model stops producing them.

Do not rewrite the 19 existing rows in the same change. Report them and let the user
decide.

**Proof test.** A draft carrying `/home/<user>/.config/...` in `files` and in `content`
stores neither form.

---

## E — a reviewer's question was stored as an asserted fact

**Answer: the extract prompt asks for the opposite. It is a prompt defect, not a code
defect.**

`extract-prompt.ts` defines `"fact"` as a "stable factual claim (API URL, schema field,
decision rationale, root cause)" and requires `"content"` to be "one or two short
sentences, **self-contained and true without the transcript**".

Nothing in the prompt asks the model to keep who said a thing or how sure they were. There
is no rule separating:

- a claim someone asserted,
- a question, a proposal or a suspicion,
- a claim verified against the code.

Worse, the "self-contained" rule pushes in the wrong direction. "A reviewer asked whether X
is unsafe" reads as transcript-dependent, and "X is unsafe" reads as self-contained, so the
instruction rewards dropping the hedge. The sampled defect is exactly that shape.

The schema cannot catch it either: `extract.schema.ts:7` admits four kinds, and none of
them means "open question". The `nextSteps` field documents "follow-ups, open questions,
TODOs", so an open question has a home, but nothing routes one there.

**Smallest fix.** Two sentences in `EXTRACT_SYSTEM_PROMPT`, under the `"content"` rule:

> Keep the epistemic status. When the transcript only asked, proposed or suspected
> something, record it that way ("a review asked whether …"), and never state it as
> established. Extract a claim as `"fact"` only when the transcript shows it was checked;
> put an unresolved question in `nextSteps`.

No code or schema change. Pair it with one evaluation case in the curator prompt tests: a
transcript whose only content is a reviewer question must not yield a `fact`.

**Proof test.** A transcript containing only "should X be unsafe here?" yields either no
memory or one whose content keeps the question form.

---

## What this does not say

- No row was changed or deleted, and no backfill is proposed.
- The sample behind finding E is 20 recent memories checked against their source sessions:
  17 correct, 1 wrong in kind, 2 overstated; 17 reusable, 3 one-off; 6 inside duplicate
  groups; 1 stale; 4 of 20 retrieved. The store-wide retrieved share is 862 of 2,856 (30%).
- Every memory in the store is model-written prose. None of these fixes changes that, so
  the open licensing question still blocks their use as a training set.
