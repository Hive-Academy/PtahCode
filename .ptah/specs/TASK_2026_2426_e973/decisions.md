# Decisions

## Classification (pre-flight)
- Type: FEATURE (keyword "implement"/"add"; GitHub feature issue).
- Depth: Full. Rationale: touches 5+ files across 3 libs (agent-sdk, auth-providers, vscode-core,
  platform-core, frontend/dashboard) plus Electron DI root. Requirements are unusually
  well-known (issue spells out steps 1-10, and the prior task's context.md already traces the
  exact blocker and the ordered follow-up a-g), so the `plan`/`architecture` phase is condensed
  into one `implementation-plan.md` rather than re-derived from scratch, but the flow and gates
  otherwise stay Full since the blast radius spans a hot path (`ownerTurnContribution`) and a
  user-visible dashboard card.
- Evidence: issue #1583 body (10 numbered steps), `.ptah/specs/TASK_2026_2374_27ee/context.md`
  (full blocker trace + ordered follow-up a-g).

## Gate 0.1 — CLI lanes
- `ptah_agent_list` result: no lane reports confirmed room. codex/kimi/grok are AT LIMIT; claude
  (cli) is disabled; copilot/cursor/opencode/pi have no usage source; antigravity shows
  unconfirmed near-limit (72%/36% Claude+GPT, resets in ~4.5h/7d) with "last reset unknown".
  "Anubis Code" (ptah-cli, anthropic-api) is same-family as this session (Claude).
- Decision: lanes = **disabled** for implementation batches (no confirmed-room lane; the ones
  with headroom are same-family or unconfirmed). Built-in subagents (Task/Agent tool) do the
  batches instead. Approval mode for gates = **user** (reported to parent via ptah_agent_report
  at each milestone; parent may redirect, but per the session contract I decide and continue if
  the parent tab is not live to answer).
- For the mandatory **independent code-logic review before first push** (CLAUDE.md + orchestration
  rule 5): attempted `antigravity` CLI lane (different model family) — failed, not signed in
  ("Run agy once in a terminal to sign in", exit 1). Attempted `opencode` CLI lane (different
  family, routing's own ranked alternative) — queued indefinitely on "waiting for memory" with no
  confirmed room, matching Gate 0.1's finding that no lane has confirmed room right now; stopped
  it rather than wait indefinitely. Falling back to the built-in `code-logic-reviewer` subagent
  (same family — Claude — as every implementer in this diff). **Weaker-evidence label: this
  review is same-family.** Reason: no cross-family CLI lane is usable in this environment at this
  time (not a credentials/setup task I can fix mid-task).

## UI surface classification
- The new card is an additional state/variant of the existing plan-limit card grid in
  `libs/frontend/dashboard` (same page, same card-grid pattern, already has a precedent — the
  `subtitleFor` "API key · pay-as-you-go" fix from TASK_2026_2374_27ee). This is NOT a new UI
  surface/screen, so the `design`/prototype/Gate 1.7 phase is skipped. Before/after screenshots
  of the affected dashboard view are still required at completion (Electron only, per CLAUDE.md).

## Gate 2 — Architecture
- `implementation-plan.md` is grounded in direct reads of the exact current code (every claim in
  it cites file:line, confirmed via `ptah_grep`/`ptah_read_symbol`, not inferred) rather than a
  separate abstract design. Given that evidentiary grounding, and that the mandatory independent
  code-logic review still runs on the implementation diff before the first push (rule 5 /
  CLAUDE.md), I am not spawning a second review pass over the plan document itself — it would
  re-derive the same research already performed and logged here. Proceeding straight to batch
  implementation. If the pre-push review surfaces an architectural problem, I fix it before
  pushing, per the one-fix-round rule.

## Gate 1 — Requirements
- The GitHub issue (#1583), authored and filed by the user who also operates the parent session,
  **is** the approved requirements document — it already enumerates steps 1-10 with acceptance
  intent (data/empty/unavailable states, honest lower-bound/unpriced labeling, regression
  safety). No separate `task-description.md` round-trip to the user is needed; Gate 1 is
  satisfied by the issue text itself. This is logged here rather than asked, per the decision
  ladder step 1 (evidence settles it).
