# Status — TASK_2026_2401_881a (handoff 2026-12-04 ~20:12 local)

Worktree `C:\projects\PtahCode\.claude-worktrees\pricing-usage-providers`, branch `fix/pricing-usage-providers`, PR #1670
(https://github.com/Hive-Academy/PtahCode/pull/1670). task.md status: in_review.

## Pushed
- 0ba09ebe48 fix(shared,usage-analytics,dashboard): attribute and price provider usage
- cec240f7f7 docs(task-specs): record final review and in-review status
- 78be3624f1 fix(dashboard): taller status-coloured plan limit bars  ← current PR head
- CI on 78be3624f1: FAILED — webview-e2e (tier picker mock), checks/ui-class-audit lint, test shard 1
  (mcp-bench host-launcher guard-mode timing flake, unrelated — do not edit mcp-bench), main/PtahCode Review rollups.

## Uncommitted in worktree (rounds 4–6, see fix-round-4/5-report.md, pricing-coverage-report.md)
- Pricing coverage: openrouter-rate-card.ts, pricing-model-inventory.ts, pricing-coverage.spec.ts (CI guard),
  Gemini 4 / Kimi API / Sonnet 5 / Opus 5 / gpt-6.2-sol rates (sourced), Haiku 5.5 base-tier fallback.
- D11 (user): Kimi Code aliases estimated at kimi-k2.7-code rate, covered-by-subscription.
- KimiSource (usage-analytics) reads ~/.kimi-code/sessions wire.jsonl usage.record.
- Read-time valuation of stored unpriced ledger rows (Antigravity).
- Codex lane model attribution (codex-lane-events.ts) + legacy disk-model borrow.
- Fable display name; Claude ledger-only owner not Selected, "No recent reading".
- CI fixes: e2e harness answers ptahCli:listModels; ui-class-audit fixed (direct audit passes).
- Coordinator checks: lint+typecheck 16/16 pass (shared, usage-analytics, persistence-sqlite, cli-agent-runtime,
  dashboard, agent-sdk, chat, webview-e2e-harness). Related tests: 5/7 pass; FAIL shared (3 Haiku-context specs)
  and usage-analytics (4 in review-lane-spend.spec.ts, 140 vs 150 tokens).

## Round 6 (done, uncommitted) — fix-round-6-report.md
- Haiku 5.5 base-tier fallback kept (lower bound; long-context tariff is 5x above 100k), specs updated, 16 IDs.
- review-lane-spend: 150 expectation double-counted Codex cache reads; fixture now shares native thread id;
  140 tokens, counted once. Lane focused runs: shared utils 1,243, usage-analytics 123, session-store 141 pass.
- No lanes in flight. Next step is Remaining #1 (coordinator re-run of related tests).

- Note: old lane f4d9c657 also ran a late queued CI turn (fix-round-4-report.md "PR #1670 CI follow-up"). It
  overlapped a5fbfca7 in time; check `git diff` for conflicts. Its mcp-bench edit was reverted by the coordinator
  (tools/ is clean); if shard 1 flakes again, the lane's analysis (release before guard sees handle) is a
  candidate separate fix — not in this PR.

## Remaining
1. Read fix-round-6-report.md; re-run `npm run verify -- --related -p shared,usage-analytics,persistence-sqlite,cli-agent-runtime,dashboard,agent-sdk,chat`
   and `-t lint,typecheck` for the same + webview-e2e-harness.
2. Independent review of rounds 4–6 diff (cross-family lane, e.g. grok), fix findings.
3. Dev build (`nx build-dev ptah-electron`, `nx copy-renderer-dev ptah-electron` under verify lock), swap
   ~/.ptah/state/sessions-dev.sqlite with a copy of sessions.sqlite(+wal) (back up first, restore after), launch
   with CDP 19334 on a folder outside the worktree, check Analytics: Kimi rows priced, Antigravity priced, Codex
   model attributed + priced, Fable label, plan-limits Claude card. Helper: .ptah/tmp/cdp.cjs.
4. Live Kimi turn on cheapest model (Kimi 5h limit has room) to confirm KimiSource picks it up. Haiku for Claude.
5. Commit (scopes in .commitlintrc.json), push, watch `gh pr checks 1670`; use `gh api .../actions/jobs/<id>/logs`
   when `gh run view --log` returns empty.
6. When all Actions checks are green, message the release coordinator session
   (ptah-ptahcode-orchestrator-v2-ca61940000h0w2sem81p602): PR #1670, final head SHA, CI green. Do not merge.

## Known limits to report to the user
- Anthropic usage/cost reports need an Admin key; no pricing API.
- Grok main-chat provider out of scope (D12); Grok analytics uses disk-reported cost.
- grok-4.7 tiers, kimi-code/k3.1-pro and 30+ other ids stay on KNOWN_UNPRICED_MODELS with reasons.
- Kimi live sidebar stats still need ACP usage from the CLI.
