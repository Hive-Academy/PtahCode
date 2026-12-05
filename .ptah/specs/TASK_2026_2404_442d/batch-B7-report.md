# Batch B7 report - Skills and docs (Component 7)

Nothing committed. No `.ts` file touched.

## Files changed
- `.claude/skills/orchestration/SKILL.md` + `plugins/ptah-core/skills/orchestration/SKILL.md`: pre-flight records `source`, `confidence`, `fallbackCause`, decoded `modelProposal.value` with threshold, `usage` (dropped `overallConfidence`/`reasons`); subagent model = card `do.args.model`.
- `.claude/skills/orchestration/references/lane-assignment.md` + plugin copy: roster/explanation/candidates/compaction text replaced by the brief-consumption rules: spawn with `do.tool` + copied `do.args` + phase prompt (`task`; `branch` for `ptah_session_start`; `description`+`prompt` for `Agent`); first fallback whose `on` has the observed trigger; act on `warnings` codes; `reviews.covers`; check `unavailable[]` and `lanes[]`; report with `report` + `learn.afterRun`, `routingSource:'pin'` after a fallback; re-decide on `refreshIf`/`expiresAt`; `detail:'trace'` only to audit or dispute; `decisions.md` fields (phase, `do.tool`, executor, `confidence.band`, `confidence.decidedBy`, warnings).
- `.claude/skills/agent-lanes/SKILL.md` + plugin copy (lines ~57-83): row-consumption and tier rules replaced by "copy the card's `do.args`; do not hand-assemble cli/model/modelTier/effort/taskKind/route"; fallback trigger rule; `pinned-at-limit` spawn warning; kept the `Routing:` reminder, pin and model-resolution sentences.
- `apps/ptah-docs/src/content/docs/agents/agent-orchestration.md`: example now `"learned": 0` and `learned +0 (n=0), exploration +5, preference +0, limit -5`; scoring formula and table list `exploration` as its own part; intro describes brief-by-default and `detail:'trace'`; explanation section says the example is a `trace` row.

## Checks
- `diff` orchestration/SKILL.md pair: empty. lane-assignment.md pair: empty.
- agent-lanes pair differs only at the two pre-existing hunks (`134,137c134` and `358,365c355,358` after line shifts; the original `142-145` and `366-373` text unchanged).
- Grep `candidates\[\]|explanation|overallConfidence|roster` over the three .claude files: only trace-mode mentions in lane-assignment.md (lines 57, 59) plus the unrelated headings/words "Live phase-kind roster" / "pinned roster" / "Announce the roster" (the phase-to-lane plan, not the tool result). No default-mode instruction left.
- Gate spec: `route-decide.gate.spec.ts` before docs edit 1 failed / 112 passed (the R2 docs test); after: Test Suites 1 passed, Tests 113 passed, 113 total, 0 failures. Log: `.ptah/tmp/brief-b7-gate.log`.

## Deviations / notes
- `pinned-at-limit` is not in code yet (B8, R21.2); the agent-lanes text describes it as the plan specifies.
- `agent-orchestration.md` line 157 still says the deadline path makes "one final size check on the legacy roster shape". Not verified against B5 behaviour; left as is.
- Scratch script `.ptah/tmp/b7edit.py` was used for edits (untracked tmp).
