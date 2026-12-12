# Context — TASK_2026_2444_0645

Issue #1733: "feat: multiple Codex accounts via one CODEX_HOME each".

- Worktree: `/home/<user>/projects/PtahCode/.claude-worktrees/feat-codex-multi-account-c8cc756369d8`
- Branch: `feat/codex-multi-account` (from `main` at `9dd5f545e1`)
- Coordinator: child session "#1733 multi Codex accounts" (parent session 58074372-7f41-47bc-b89a-05cb754b7367)

## Phase limit

Research, plan (`task-description.md`) and architecture (`implementation-plan.md`) only, each
document with cross-side review. No production code until the parent says #1758 (and, if
needed, #1732) has merged.

## Siblings

| Issue | Task | Branch | Relation |
| --- | --- | --- | --- |
| #1758 | TASK_2026_2437_229f | `refactor/flatten-provider-id` | Binding rule D-2..D-5: one provider id per connection (one route + one credential kind). Blocks implementation. |
| #1732 | TASK_2026_2443_4054 | `feat/gemini-codex-api-cards` | Owns the names of the new Codex/Gemini API-key ids. An account = a connection instance under a provider id. |
| #1730 | TASK_2026_2439_c68f | `fix/codex-signin-mode-card` | Codex card reads the id, no mode field. |

## Protocol rule

Official surfaces only: Codex App Server JSON-RPC (`account/login/start`), ACP methods the agent
advertises, documented CLI flags and env vars. Never private endpoints. Never read or copy
another tool's token files or keyring.

## User-reserved

Vendor-terms risk and any shipping decision → report to the parent with `ptah_agent_report`.

## Gate 0.1 — CLI lanes

- Preference source: parent request ("use CLI lanes via ptah_agent_spawn and parallelize the
  three research items"); `ptah_memory_search` returned no stored preference.
- Mode: `enabled`. Approval mode: `lane-review` (parent request also asks for cross-side review).
- `ptah_agent_list` (2026-12-12 ~14:52 UTC): codex installed, confirmed room (weekly 0%);
  claude installed, limits not tracked; grok installed, no usage source; antigravity
  Claude/GPT AT LIMIT (resets 2026-12-14 16:29 UTC); antigravity Gemini unknown (82% weekly);
  kimi AT LIMIT (monthly, resets 2026-12-25); copilot, cursor, opencode, pi not installed.

## Lanes

| Phase | Lane | Agent id | Deliverable | Verdict |
| --- | --- | --- | --- | --- |
| R1 Codex homes (code survey) | codex (`gpt-6.3-astra`, medium) | 597913fd-6d4e-45c7-b7a0-2866b92f38b6 | `research/r1-codex-homes.md` | |
| R2 Antigravity probe | claude (lane default) | 27905dc3-4977-458e-9171-208fed264e71 | `research/r2-antigravity-probe.md` | delivered, spot-checked (verdict: shared credential store) |
| R3 Vendor terms | subagent `researcher-expert` (fallback) | subagent run a22eaf4b55f25b982 | `research/r3-vendor-terms.md` | delivered; risk reported to parent |
| B1 shared contracts | codex (`gpt-6.2-sol`, max; route 5aa97eff) | 17f35db2-f8ec-4c5b-a198-c0d11a2f260f | `impl/B1-report.md` | delivered; spot-checked; ripple fixed by coordinator (E-2) |
| B2 migration 0095 | codex (`gpt-6.2-sol`, max; route 5aa97eff) | 1d8baeec-7f25-4b03-bb1c-511b7122b64c | `impl/B2-report.md` | running |

Note: the first R2 (claude) and R3 (grok) spawns were refused with "Maximum concurrent agent
limit reached (5)": four lanes of other sessions were running. **Subagent reason (R3):** host
concurrency cap, not a vendor limit; R3 needs only web access, so an in-process subagent can do
it. R2 needs to run `agy` without permission prompts, so it waited and was spawned again when a
slot freed.

## Phases

| Phase | Author | Reviewer | Artifact | State |
| --- | --- | --- | --- | --- |
| research | lanes R1-R3 + orchestrator synthesis | — (evidence spot-check) | `research-report.md` | done |
| plan | subagent project-manager (runs ad34ef8cb5ae040da, ae833e9b11e39c49c) | codex lane 618bfceb (review) + c045bbc7 (re-review) | `task-description.md` | Gate 1 PASSED (lane-review): REVISE -> round 1 -> APPROVED; orchestrator applied the non-blocking edits (Q2/Q8/Q9, FR-23) |
| architecture | subagent software-architect (initial + round 1 + round 2 parts A/B) | codex lane 334a1a2c (review), deeb4b52 (re-review 1), 1e77a440 (re-review 2) | `implementation-plan.md` | Gate 2 NOT passed. REVISE at the revise cap (2 rounds) -> user allowed one extra round (U-3) -> re-review 3 (1d4876da) still REVISE: 1 Serious (second ambient home live/import reference mismatch) + 1 Moderate (B11f producer/type files). Per U-3: draft PR with these open items listed, then stop. POST-#1758 (P-1, P-2): round 4 (architect) -> REVISE (15f7cafd), round 5 (orchestrator) -> REVISE (84663819, one new ordering defect), round 6 -> **Gate 2 APPROVED** (e82bd90d, codex session 01a26b58-47b1-7e00-93c6-7431b0e54787). |
| implement | codex lanes (startable set D-15) | Claude-family code-logic review | batches B1, B2, B3a, B3b, B4a, B11a, B11e, B11h, B4c, B4b, B11c, B11d | NOT STARTED — next session |
