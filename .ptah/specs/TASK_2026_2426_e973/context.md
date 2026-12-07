# Show usage and cost for Claude and Codex API-key providers (issue #1583)

## Source
- GitHub issue #1583 (open, author abdallah-khalil). Full text read via `gh issue view 1583`.
- Prior trace: `.ptah/specs/TASK_2026_2374_27ee/context.md` in the primary checkout — this is the
  v2.0.0 pricing-dashboard task that deferred this exact feature to v2.0.1 and left a full
  "why deferred" trace (steps a-g) which this task's plan follows directly.

## Goal
A Claude provider on an Anthropic API key, and a Codex provider whose App Server account is
`apiKey` (`getBillingMode()` = `api-key`), each show a real dashboard card
"API key · pay-as-you-go" with input/output/cache-read/cache-write tokens and known cost for
today/7d/30d, instead of "No plan limits (API key)". Subscription sessions (Claude plan / ChatGPT
plan) keep their plan-limit meters unchanged and write no ledger rows.

## Issue steps (1-10; 7-10 are Codex scope)
1. Register `LaneSpendLedgerService` in the Electron (and CLI) DI composition root.
2. Fan out `SESSION_USAGE_SINK` (composite sink) so usage reaches both the SQLite sink and the ledger.
3. Set `billingMode`/`ownerKey` in `ownerTurnContribution()` (session-stats-owner.service.ts), hot
   path, best-effort/never-throws; and in the Codex producers (`codex-checkpoint`,
   `provider-session`) when the Codex home bills by API key.
4. Price Codex/OpenAI models (input, cached input, output); unknown models marked unpriced, never zero cost.
5. Plan-limit owner discovery reads `readSpend` for API-key owners (typed optional field on
   `PlanLimitOwnerSnapshot`); no ChatGPT plan limits for an API-key Codex home.
6. Build the card in `libs/frontend/dashboard` with data/empty("recorded since …")/unavailable
   states; label lower-bound and unpriced costs honestly.
7. Tests for each step + regression checks (subscription sessions unaffected, existing
   lane-spend specs unaffected).

## Boundaries
Sibling session works issue #1582 (Codex/Antigravity API-key sign-in UI & storage) in parallel.
Do NOT touch: `codex-protocol-methods.ts` login methods, `CodexLoginService`, `auth:setApiKey` for
codex, `ApiKeyStrategy` env changes, provider-card credential UI. Detect Codex API-key billing
only through the existing `getBillingMode()` so this works even when the key was set outside Ptah
(`codex login --api-key`).

## Workflow constraints (from CLAUDE.md, repeated here per instructions)
- Electron first; CLI lanes run only focused jest/tsc/eslint, never `npm run verify`/`nx`.
- Verification: `npm run verify -- --related -p A,B` then `npm run verify -- -t lint,typecheck -p A,B`.
  Never workspace-wide/build/serve/e2e.
- Independent code-logic review before first push.
- Commit foreground, push background, open PR against main, watch CI, never merge/force-push/remove worktree.
