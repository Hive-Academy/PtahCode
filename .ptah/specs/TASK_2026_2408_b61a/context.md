# Task Context - TASK_2026_2408_b61a

## User Request
Parent session's decision on finding 7 / R21.1 (kimi cross-family review of TASK_2026_2404_442d):
provider usage-limit failures must be resolved to a parsed limit-window kind (five-hour | weekly |
unknown) and reset timestamp, persisted with the lane outcome, and used by
`deriveLaneLimitVerdict` to block until that reset even when an older probe confirmed room. Full
goal text is kept verbatim in the originating session; see task.md description and the numbered
requirements list the parent gave (parse -> persist -> verdict -> wait-until alignment -> unknown
reporting -> failure-count union), plus the four named consumers to update.

## Task Type
FEATURE

## Complexity
Complex

## Strategy
Depth: **Full** (override of the pre-flight model suggestion of Partial, confidence 0.76).
Rationale logged in decisions.md: the change touches 5+ files across 3 libs (shared verdict util,
lane-outcomes persistence + migration, 5 provider parsers, 4 consumers) and includes a schema
migration, which is the table's explicit Full trigger regardless of how well-specified the
requirements are.
Flow (software pack, FEATURE): plan -> document-review -> architecture -> document-review ->
batch -> implement -> review -> tests -> completion -> research (after-QA scan).
No `design` phase: no UI surface is added or redesigned.

## CLI Lanes (Gate 0.1)
- Preference source: `ptah_memory_search` returned no hits -> no stored preference.
- `ptah_agent_list`: kimi installed, confirmed room (5h reset ~16:43 UTC, monthly 68%). antigravity
  installed; Gemini sub-lane state unknown (no confirmed reset), Claude/GPT sub-lane at limit. codex
  at limit. Task rules additionally forbid codex and grok for this task's cross-family review.
- Decision: lanes **enabled** (capable spawnable lane = kimi). Approval mode for Gates 1/1.7/2:
  **lane-review** (cross-side reviewer's APPROVED passes the gate without waiting).
- Cross-family reviewer for this task: antigravity gemini-4-neon-high (pinReason required, since no
  route exists yet) or kimi, per task rules. Prefer antigravity/gemini for cross-family diversity
  from the implementer (claude/sonnet); fall back to kimi if antigravity/gemini is unavailable when
  needed, noting the reason.

## Ownership boundaries (hard constraint)
Never edit TASK_2026_2402_3d80-owned files: auth-providers quota readers, the ledger,
`plan-usage.service.ts`, shared plan-limit types, `plan-limits` utils, acp-runtime, agent-sdk,
usage-analytics, frontend. If parsing needs one of these, stop and report to the parent instead of
editing.

## Parallel work (coordination risk)
Sibling branch `feat/limit-followups` may touch `agent-limit-evidence.ts` and the lane-outcomes
reader (2,000-row cap, workspace filter for stop records, `$limits` RPC `includeLocalEvidence`
parity). Keep edits to those two files minimal and merge origin/main (never rebase) if it lands
first.

Parent coordination note (2026-12-06): the sibling may also add its own lane-outcomes migration
for time-window reads. The parent told it to avoid migration number `0089` (this task's number,
per `implementation-plan.md` Component 4). Re-check `main`'s migration head
(`libs/backend/persistence-sqlite/src/lib/migrations/index.ts`) right before this task's first
commit and again right before push; if the sibling merged a migration first, renumber this
task's `0089_lane_outcome_limit_reset.{ts,spec.ts}` to the next free number and update the spec's
`version <= N` filter, per the plan's own "Merge risk" instruction.

Parent re-sent this same coordination note on 2026-12-06 after the stream-exit (belt-and-braces,
in case it did not cross the prior handoff) - recording it here explicitly so it survives any
later handoff too. Checked at the time of the re-send: `main`'s migration head is still
`0088_memory_owner` (`migrations/index.ts:118,577-578`); `0089` remains free. **Action before
every commit and again immediately before push**: re-run
`git log -1 --format=%H -- libs/backend/persistence-sqlite/src/lib/migrations/index.ts` after a
fresh `git fetch origin`/merge of `origin/main`, and open the file's tail for the highest
`00NN_*` import; if a sibling migration now occupies `0089`, renumber this task's migration (and
its spec's `version <= N` filter) to the next free number before committing/pushing.

## Conversation Summary
- Parent's cross-family review (kimi, TASK_2026_2404_442d) flagged finding 7 as "kept as designed"
  and explicitly deferred the user decision on whether a fresh usage-limit failure should override
  an older confirmed-room probe. The parent has now decided: yes, mark the lane, using the parsed
  reset when known.
- Sibling task TASK_2026_2405_c2fb's review-response.md lists the still-open deferred items this
  task must close: "4814035359/63 reset lost after the 30-min record TTL" (needs the lane-outcomes
  schema change) and the PR #1680 round-5 Minor ("wait-until can show an already-elapsed time 15-60
  min after a failure" -> align `resetsAt` with block end or clamp to `now` in
  `currentLaneLimitVerdict`).
- R21.1's current wording (60 min widely effective because of `RECENT_FAILURE_BLOCK_MS`) must be
  reconciled with the new rule: block until the *parsed* reset when known; the 60-minute bound
  applies only when no reset could be parsed.
