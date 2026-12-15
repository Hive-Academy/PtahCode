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
| B2 migration 0095 | codex (`gpt-6.2-sol`, max; route 5aa97eff) | 1d8baeec-7f25-4b03-bb1c-511b7122b64c | `impl/B2-report.md` | delivered; reviewed with B1 (`impl/code-logic-review-B1-B2*.md`); committed 388e02e1d2 |
| B3a, B3b, B4a, B11a, B11c, B11e | codex (`gpt-6.2-sol`, max) + claude code-logic review each | earlier sessions (ids in the session logs) | `impl/<batch>-report.md`, `impl/code-logic-review-<batch>*.md` | delivered, reviewed, committed (82f10b6aa1, d44914fd9d, 1fed7a7d79, 83973ae101, aaa9013233) |
| B11h | codex (`gpt-6.2-sol`, max) | d7ebb60f-866b-4fa6-afb8-710054abc0f4, fix f8b398c0-8a74-43aa-bd9e-9763464e443b; review claude 0db7f3aa-6f39-4815-a519-d0209da5d395 | `impl/B11h-report.md` | APPROVED; committed 74ff2c4151 |
| B4c | codex (`gpt-6.2-sol`, max) | 27fb9c38-49e2-4ea3-9428-81d1de1eb4ed, fix a0489dff-b53e-443e-9958-24e4e7502f3e; review claude 0f15358f-3328-43bc-9095-dbc8b95659ef | `impl/B4c-report.md` | APPROVED; committed 695a9d9cd1 |
| B4b | codex (`gpt-6.2-sol`, max) | 1265fff1-ee24-4e40-b516-a0b4de768da9, fix eebd93a5-6fce-4a3a-91f7-6b2671dfde75; review claude f23bc42c-7290-41c7-9c5f-4845ac67e940, re-review 9d5160b5-5a1a-4143-8d3f-0e0de04a091f | `impl/B4b-report.md` | APPROVED after round 1; committed f3c98aa417 |
| B11i live sink + replay | codex (`gpt-6.2-sol`, max; route 55a455a1) | faeffc3e-fd0b-415c-bdf0-197cb4828609, fix + B11l 48b541b6-6863-41df-a38c-880cb3bf3b25; review claude dd18c332-30c7-477f-8602-7132a7027c46, re-review 4f75cccc-227a-417b-bcf3-e5359db712bc | `impl/B11i-report.md`, `impl/B11i-fix-report.md` | APPROVED 9/10 after round 1; committed f7eb61cf15 (with B11l, D-27) |
| B11d report dedup + cache key | codex (`gpt-6.2-sol`, max; route 1e925ba3) | fea7787b-4aa7-4ad5-9bf0-89ba9b5e672d; review claude 7310f8a2-f063-42e1-8501-7ac10463ed62 | `impl/B11d-report.md` | APPROVED 8/10 (D1 -> B11k, D-26); committed f6e30cf8b6 |
| B11j ledger dedup per account | codex (`gpt-6.2-sol`, max; route e5a58627) | 078abd0b-e380-4f4c-99f7-282e25be83eb, fix f3ae625c-18b7-475c-9fa7-0398af717f33 (tests only, checked by coordinator); review claude opus 2f6fd7cc-7ccb-4e28-9543-525fd63657a4 | `impl/B11j-report.md`, `impl/B11j-fix-report.md` | APPROVED 8/10; committed 288a53e0f1 |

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
| implement | codex lanes (startable set D-15) | Claude-family code-logic review | batches B1, B2, B3a, B3b, B4a, B11a, B11e, B11h, B4c, B4b, B11c done; B11d, B11i, B11l, B11j done; B11b, B11f, B11g, B11k done (review `impl/code-logic-review-B11bfgk.md`; fixed S1, M2, m1-m3). Known open item M1: until B7a/B7d/B8a supply the admitted usage reference, live chat and lane turns of a second (non-owner) ambient home are stored as `ambient` while imports use `ambient:<fp>`, so such a turn can count twice; B7a/B7d/B8a/B12 are merge conditions before release | in progress |
